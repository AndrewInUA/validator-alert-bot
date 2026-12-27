/**
 * One mainnet stake reading, one line per pool.
 * Foundation stake is listed first. Stake that matches no pool is one closing line.
 */

const { escapeHtml, accountLink, linkedLabel } = require("./html");
const { DUST_LAMPORTS, formatSol, readStakeSlice, summarizeStake, movementLine } = require("./stake-line");
const { decodeBase58, encodeBase58 } = require("./pool-directory");
const { isPubkey } = require("./text");

const MAX_LEAVING = 20;
const MAX_STAKE_LINKS = 12;
const VISIBLE_DUST = 500_000n;
const LARGE_WALLET_LAMPORTS = 1_000_000_000_000n;

function hexOf(pubkey) {
  const key = decodeBase58(pubkey);
  return key ? key.toString("hex") : "";
}

function lookup(row, directory, ids) {
  const withdrawer = row.withdrawer.toString("hex");
  const staker = row.staker.toString("hex");
  const byWithdrawer = directory?.withdrawers?.get(withdrawer);
  if (byWithdrawer) return byWithdrawer;
  const byStaker = directory?.stakers?.get(staker);
  if (byStaker) return byStaker;
  if (ids.voteWithdrawer && withdrawer === ids.voteWithdrawer) return { group: "self", name: "Self-stake" };
  if (ids.identity && withdrawer === ids.identity) return { group: "identity", name: "Identity" };
  return { group: "other", name: "Other delegators" };
}

function bucketStake(epoch, slices, directory, ids) {
  const current = BigInt(epoch);
  const buckets = new Map();
  for (const slice of slices || []) {
    const row = readStakeSlice(slice);
    if (!row || row.stake <= 0n) continue;
    const active = row.activation < current && row.deactivation >= current;
    const warming = row.activation === current && row.deactivation > current;
    if (!active && !warming) continue;
    const source = lookup(row, directory, ids);
    const bucket = buckets.get(source.group) || {
      group: source.group,
      name: source.name,
      active: 0n,
      warming: 0n,
      cooling: 0n,
      accounts: 0
    };
    if (active) {
      bucket.active += row.stake;
      bucket.accounts += 1;
      if (row.deactivation === current) bucket.cooling += row.stake;
    } else {
      bucket.warming += row.stake;
    }
    buckets.set(source.group, bucket);
  }
  return [...buckets.values()];
}

function rank(group) {
  if (group === "SFDP_STAKE") return 0;
  if (group === "self") return 2;
  if (group === "identity") return 3;
  if (group === "other") return 4;
  return 1;
}

function ordered(rows) {
  return rows.slice().sort((a, b) => {
    const place = rank(a.group) - rank(b.group);
    if (place) return place;
    if (a.active === b.active) return a.name.localeCompare(b.name);
    return a.active > b.active ? -1 : 1;
  });
}

function rowLine(row) {
  const notes = [];
  if (row.warming >= DUST_LAMPORTS) notes.push(`${formatSol(row.warming)} SOL warming up`);
  if (row.cooling >= DUST_LAMPORTS) notes.push(`${formatSol(row.cooling)} SOL cooling down`);
  if (row.group === "other" && row.accounts > 1) notes.push(`${row.accounts} accounts`);
  if (row.active > 0n) {
    const extra = notes.length ? ` (${notes.join(", ")})` : "";
    return `${escapeHtml(row.name)}: ${formatSol(row.active)} SOL${extra}`;
  }
  if (!notes.length) return "";
  return `${escapeHtml(row.name)}: ${notes[0]}`;
}

function pubkeyOf(buf) {
  if (!buf || buf.length !== 32 || buf.every(byte => byte === 0)) return "";
  const text = encodeBase58(buf);
  return isPubkey(text) ? text : "";
}

function sourcePhrase(name) {
  if (name === "Foundation") return "the Foundation";
  if (name === "Self-stake") return "self-stake";
  if (name === "Identity") return "the identity account";
  return name;
}

function addressLink(pubkey, cluster) {
  const text = escapeHtml(pubkey || "");
  if (!isPubkey(pubkey)) return text;
  return `<a href="${accountLink(pubkey, cluster)}">${text}</a>`;
}

function isCooling(row, current) {
  return row.activation < current && row.deactivation === current;
}

function isWarming(row, current) {
  return row.activation === current && row.deactivation > current;
}

/**
 * Stake accounts in one movement, one row per wallet.
 * A known pool stays one row. Everyone else is the withdrawer address.
 */
function movingGroups(epoch, accounts, directory, ids, matches) {
  let current;
  try {
    current = BigInt(epoch);
  } catch {
    return [];
  }
  const groups = new Map();
  for (const account of accounts || []) {
    const slice = account && account.slice ? account.slice : account;
    const row = readStakeSlice(Buffer.isBuffer(slice) ? slice : null);
    if (!row || row.stake <= 0n) continue;
    if (!matches(row, current)) continue;
    const source = lookup(row, directory, ids || {});
    const named = source.group !== "other";
    const withdrawer = pubkeyOf(row.withdrawer);
    const staker = pubkeyOf(row.staker);
    const key = named ? `name:${source.group}` : `key:${withdrawer}`;
    const bucket = groups.get(key) || {
      name: named ? source.name : withdrawer,
      named,
      lamports: 0n,
      staker,
      stakeAccounts: []
    };
    if (bucket.staker !== staker) bucket.staker = "";
    bucket.lamports += row.stake;
    if (account && account.pubkey) bucket.stakeAccounts.push(account.pubkey);
    groups.set(key, bucket);
  }
  return [...groups.values()].sort((a, b) => {
    if (a.lamports === b.lamports) return String(a.name).localeCompare(String(b.name));
    return a.lamports > b.lamports ? -1 : 1;
  });
}

function leavingGroups(epoch, accounts, directory, ids) {
  return movingGroups(epoch, accounts, directory, ids, isCooling);
}

function stakeAccountSentence(pubkeys, cluster) {
  const keys = [...new Set((pubkeys || []).filter(isPubkey))].sort();
  if (!keys.length) return "";
  if (keys.length > MAX_STAKE_LINKS) return `, across ${keys.length} stake accounts`;
  const links = keys.map(key => addressLink(key, cluster));
  if (keys.length === 1) return `. Stake account ${links[0]}`;
  return `. Stake accounts ${links.join(", ")}`;
}

function leavingLine(group, cluster, { detail = true } = {}) {
  const who = group.named ? escapeHtml(sourcePhrase(group.name)) : addressLink(group.name, cluster);
  const staker = detail && !group.named && group.staker && group.staker !== group.name
    ? `, staker ${addressLink(group.staker, cluster)}`
    : "";
  const accounts = detail ? stakeAccountSentence(group.stakeAccounts, cluster) : "";
  return `${formatSol(group.lamports)} SOL from ${who}${staker}${accounts}.`;
}

function remainderLine(rows, { hideIfUnderDust, lead }) {
  if (!rows.length) return "";
  const lamports = rows.reduce((sum, row) => sum + row.lamports, 0n);
  if (lamports < VISIBLE_DUST) return "";
  if (hideIfUnderDust && lamports < DUST_LAMPORTS) return "";
  const wallets = rows.length;
  const noun = wallets === 1 ? "wallet" : "wallets";
  const kind = lead ? `${lead} ` : "";
  return `${formatSol(lamports)} SOL from ${wallets} ${kind}${noun}.`;
}

function bySize(a, b) {
  if (a.lamports === b.lamports) return String(a.name).localeCompare(String(b.name));
  return a.lamports > b.lamports ? -1 : 1;
}

function isPool(group) {
  return group.named && group.name !== "Self-stake" && group.name !== "Identity";
}

function isOwn(group) {
  return group.name === "Self-stake" || group.name === "Identity";
}

function accountsOf(input) {
  return input.accounts && input.accounts.length
    ? input.accounts
    : (input.slices || []).map(slice => ({ pubkey: "", slice }));
}

function splitSources(groups) {
  const pools = groups.filter(isPool).filter(group => group.lamports >= VISIBLE_DUST).sort((a, b) => {
    const aFoundation = a.name === "Foundation" ? 0 : 1;
    const bFoundation = b.name === "Foundation" ? 0 : 1;
    if (aFoundation !== bFoundation) return aFoundation - bFoundation;
    return bySize(a, b);
  });
  const own = groups.filter(isOwn).filter(group => group.lamports >= DUST_LAMPORTS).sort(bySize);
  const wallets = groups.filter(group => !group.named).sort(bySize);
  return { pools, own, wallets };
}

function sourceLines(groups, cluster, labels, { detail, walletFloor }) {
  const { pools, own, wallets } = splitSources(groups);
  const namedFloor = walletFloor == null ? DUST_LAMPORTS : walletFloor;
  const bigWallets = wallets.filter(group => group.lamports >= namedFloor);
  const shownWallets = bigWallets.slice(0, MAX_LEAVING);
  const foldedWallets = bigWallets.slice(MAX_LEAVING);
  const walletLines = shownWallets.map(group => leavingLine(group, cluster, { detail }));
  const extra = remainderLine(
    foldedWallets.concat(wallets.filter(group => group.lamports < namedFloor)),
    {
      hideIfUnderDust: pools.length === 0 && own.length === 0 && shownWallets.length === 0,
      lead: shownWallets.length || foldedWallets.length ? "more" : (detail ? "smaller" : "")
    }
  );
  if (extra) walletLines.push(extra);
  const lines = [];
  if (pools.length) {
    lines.push(labels.pools, ...pools.map(group => leavingLine(group, cluster, { detail })));
  } else if (own.length || walletLines.length) {
    lines.push(labels.none);
  }
  if (own.length) {
    if (lines.length) lines.push("");
    lines.push(labels.own, ...own.map(group => leavingLine(group, cluster, { detail })));
  }
  if (walletLines.length) {
    if (lines.length) lines.push("");
    lines.push(labels.wallets, ...walletLines);
  }
  return lines.join("\n");
}

/**
 * Pools and wallets behind "cooling down and leaves next epoch".
 * Stake keeps the wallet, staker, and stake-account addresses.
 * Empty when nothing above 1 SOL is leaving.
 */
function leavingText(input) {
  if (!input) return "";
  const ids = {
    voteWithdrawer: hexOf(input.voteWithdrawer),
    identity: hexOf(input.identity)
  };
  const cluster = input.cluster || "mainnet-beta";
  const groups = leavingGroups(input.epoch, accountsOf(input), input.directory, ids);
  return sourceLines(groups, cluster, {
    pools: "Pools taking stake off:",
    none: "No pool is taking stake off.",
    own: "Your own stake:",
    wallets: "Wallets taking stake off:"
  }, { detail: true });
}

/**
 * Check names the pools that are warming up or cooling down.
 * A wallet is named only when it is moving at least 1,000 SOL.
 * Smaller wallets stay one total. Stake-account addresses stay on Stake.
 */
function leavingSummary(input) {
  if (!input) return "";
  const ids = {
    voteWithdrawer: hexOf(input.voteWithdrawer),
    identity: hexOf(input.identity)
  };
  const cluster = input.cluster || "mainnet-beta";
  const accounts = accountsOf(input);
  const warming = sourceLines(
    movingGroups(input.epoch, accounts, input.directory, ids, isWarming),
    cluster,
    {
      pools: "Pools adding stake:",
      none: "No pool is adding stake.",
      own: "Your own stake warming up:",
      wallets: "Wallets adding stake:"
    },
    { detail: false, walletFloor: LARGE_WALLET_LAMPORTS }
  );
  const cooling = sourceLines(
    movingGroups(input.epoch, accounts, input.directory, ids, isCooling),
    cluster,
    {
      pools: "Pools taking stake off:",
      none: "No pool is taking stake off.",
      own: "Your own stake:",
      wallets: "Wallets taking stake off:"
    },
    { detail: false, walletFloor: LARGE_WALLET_LAMPORTS }
  );
  return [warming, cooling].filter(Boolean).join("\n\n");
}

/**
 * The Stake button text for one validator.
 * `slices` are the 168-byte stake account slices from offset 12.
 */
function stakeReport(input) {
  const linked = linkedLabel(input.label, input.vote, input.cluster || "mainnet-beta");
  const ids = {
    voteWithdrawer: hexOf(input.voteWithdrawer),
    identity: hexOf(input.identity)
  };
  const rows = ordered(bucketStake(input.epoch, input.slices, input.directory, ids))
    .map(rowLine)
    .filter(Boolean);
  if (!rows.length) return `${linked} on mainnet has no active stake.`;
  const active = bucketStake(input.epoch, input.slices, input.directory, ids)
    .reduce((total, row) => total + row.active, 0n);
  const movement = movementLine({
    cluster: input.cluster || "mainnet-beta",
    ...summarizeStake(input.epoch, input.slices)
  });
  const report = [
    `${linked} on mainnet. Active stake is ${formatSol(active)} SOL.`,
    movement,
    "",
    ...rows
  ].filter((line, index, all) => line !== "" || all[index - 1] !== "").join("\n");
  const who = leavingText(input);
  return who ? `${report}\n\n${who}` : report;
}

module.exports = {
  bucketStake,
  stakeReport,
  leavingText,
  leavingSummary
};
