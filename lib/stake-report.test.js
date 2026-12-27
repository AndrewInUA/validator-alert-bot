const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const { decodeBase58, encodeBase58, directoryFromCsv, directoryFromEntries, fallbackDirectory } = require("./pool-directory");
const { stakeReport, leavingText, leavingSummary } = require("./stake-report");

const EPOCH = 1080n;
const FOREVER = (1n << 64n) - 1n;
const FOUNDATION = "4ZJhPQAgUseCsWhKvJLTmmRRUV74fdoTpQLNfKoekbPY";
const JITO = "6iQKfEyhr3bZMotVkW6beNZz5CPAkiwvgV2CTje9pVSS";
const MARINADE_STAKER = "stWirqFCf2Uts1JBL1Jsd3r6VBWhgnpdPxCTe1MFjrq";
const SELF = "7cgg6KhPd1G8oaoB48RyPDWu7uZs51jUpDYB3eq4VebH";

function slice({ withdrawer, staker, stake, activation = 1000n, deactivation = FOREVER }) {
  const buf = Buffer.alloc(168);
  if (staker) buf.set(staker, 0);
  if (withdrawer) buf.set(withdrawer, 32);
  buf.writeBigUInt64LE(BigInt(stake), 144);
  buf.writeBigUInt64LE(BigInt(activation), 152);
  buf.writeBigUInt64LE(BigInt(deactivation), 160);
  return buf;
}

const directory = directoryFromEntries([
  { type: "W", group: "SFDP_STAKE", pubkey: FOUNDATION },
  { type: "W", group: "JITO_POOL", pubkey: JITO },
  { type: "S", group: "MARINADE", pubkey: MARINADE_STAKER },
  { type: "W", group: "MARINADE", pubkey: "9eG63CdHjsfhHmobHgLtESGC8GabbmRcaSpHAZrtmhco" }
]);

describe("stakeReport", () => {
  it("lists the Foundation first, then each pool, then stake that is not from a pool", () => {
    const text = stakeReport({
      label: "AndrewInUA",
      vote: "3QPGLackJy5LKctYYoPGmA4P8ncyE197jdxr1zP2ho8K",
      cluster: "mainnet-beta",
      epoch: EPOCH,
      directory,
      voteWithdrawer: SELF,
      slices: [
        slice({ withdrawer: decodeBase58(JITO), stake: 30_000_000_000_000n }),
        slice({ withdrawer: decodeBase58(FOUNDATION), stake: 10_000_000_000_000n }),
        slice({
          staker: decodeBase58(MARINADE_STAKER),
          withdrawer: Buffer.alloc(32, 4),
          stake: 2_500_000_000_000n,
          activation: EPOCH
        }),
        slice({ withdrawer: decodeBase58(SELF), stake: 114_000_000_000n }),
        slice({ withdrawer: Buffer.alloc(32, 9), stake: 50_000_000_000n }),
        slice({ withdrawer: Buffer.alloc(32, 8), stake: 25_000_000_000n })
      ]
    });
    const foundationAt = text.indexOf("Foundation: 10,000 SOL");
    const jitoAt = text.indexOf("Jito: 30,000 SOL");
    assert.ok(foundationAt >= 0 && foundationAt < jitoAt);
    assert.match(text, /2,500 SOL from other sources is still warming up/);
    assert.match(text, /Nothing is cooling down/);
    assert.match(text, /Marinade: 2,500 SOL warming up/);
    assert.match(text, /Self-stake: 114 SOL/);
    assert.match(text, /Other delegators: 75 SOL \(2 accounts\)/);
    assert.match(text, /Active stake is 40,189 SOL/);
    assert.doesNotMatch(text, /300,000/);
  });
});

describe("leavingText", () => {
  const wallet = "HeuHoyDzC4CaS18k2tCZ6i8F7r7Tic8as158FTXcafYE";
  const staker = "7cgg6KhPd1G8oaoB48RyPDWu7uZs51jUpDYB3eq4VebH";
  const stakeA = "Stake11111111111111111111111111111111111111";
  const stakeB = "SysvarC1ock11111111111111111111111111111111";

  function cooling({ withdrawer, staker: stakerKey, stake, deactivation = EPOCH, pubkey }) {
    return {
      pubkey,
      slice: slice({
        withdrawer: decodeBase58(withdrawer),
        staker: stakerKey ? decodeBase58(stakerKey) : null,
        stake,
        deactivation
      })
    };
  }

  it("names the Foundation and each other wallet that is cooling down", () => {
    const text = leavingText({
      epoch: EPOCH,
      directory,
      cluster: "mainnet-beta",
      accounts: [
        cooling({ withdrawer: FOUNDATION, stake: 75_833_000_000n, pubkey: stakeA }),
        cooling({ withdrawer: wallet, staker, stake: 1_000_000_000_000n, pubkey: stakeB }),
        cooling({ withdrawer: wallet, staker, stake: 133_049_000_000n, pubkey: "Vote111111111111111111111111111111111111111" })
      ]
    });
    assert.match(text, /^Pools taking stake off:\n/);
    assert.doesNotMatch(text, /No pool is taking stake off/);
    const walletAt = text.indexOf("Wallets taking stake off:");
    const foundationAt = text.indexOf("the Foundation");
    assert.ok(foundationAt >= 0 && walletAt > foundationAt);
    assert.match(text, /1,133\.049 SOL from <a href="https:\/\/explorer\.solana\.com\/address\/HeuHoyDzC4CaS18k2tCZ6i8F7r7Tic8as158FTXcafYE\?cluster=mainnet-beta">HeuHoyDzC4CaS18k2tCZ6i8F7r7Tic8as158FTXcafYE<\/a>, staker /);
    assert.match(text, new RegExp(`staker <a href="https:\\/\\/explorer\\.solana\\.com\\/address\\/${staker}\\?cluster=mainnet-beta">${staker}<\\/a>`));
    assert.match(text, /Stake accounts /);
    assert.match(text, /75\.833 SOL from the Foundation\. Stake account /);
    assert.match(text, new RegExp(stakeA));
  });

  it("says when no pool is leaving, and does not call self-stake a pool", () => {
    const text = leavingText({
      epoch: EPOCH,
      directory,
      voteWithdrawer: SELF,
      accounts: [
        cooling({ withdrawer: SELF, stake: 10_000_000_000_000n, pubkey: stakeA }),
        cooling({ withdrawer: wallet, stake: 2_000_000_000_000n, pubkey: stakeB })
      ]
    });
    assert.match(text, /^No pool is taking stake off\./);
    assert.match(text, /Your own stake:\n10,000 SOL from self-stake/);
    assert.match(text, /Wallets taking stake off:/);
    assert.doesNotMatch(text, /Pools taking stake off/);
  });

  it("stays quiet when the cooling stake is under 1 SOL", () => {
    const text = leavingText({
      epoch: EPOCH,
      directory,
      accounts: [cooling({ withdrawer: wallet, stake: 400_000_000n, pubkey: stakeB })]
    });
    assert.equal(text, "");
  });

  it("keeps a sub-SOL remainder so the lines still add up", () => {
    const text = leavingText({
      epoch: EPOCH,
      directory,
      accounts: [
        cooling({ withdrawer: FOUNDATION, stake: 2_000_000_000_000n, pubkey: stakeA }),
        cooling({ withdrawer: wallet, stake: 400_000_000n, pubkey: stakeB })
      ]
    });
    assert.match(text, /Pools taking stake off:\n2,000 SOL from the Foundation/);
    assert.match(text, /Wallets taking stake off:\n0\.4 SOL from 1 smaller wallet\./);
  });

  it("round-trips a withdrawer address", () => {
    assert.equal(encodeBase58(decodeBase58(wallet)), wallet);
  });

  it("links each stake account, and folds the list once it is long", () => {
    const four = [];
    for (let i = 1; i <= 4; i += 1) {
      four.push(cooling({
        withdrawer: wallet,
        stake: 1_000_000_000_000n,
        pubkey: encodeBase58(Buffer.alloc(32, i))
      }));
    }
    const listed = leavingText({ epoch: EPOCH, accounts: four });
    assert.match(listed, /No pool is taking stake off/);
    assert.match(listed, /Wallets taking stake off:\n4,000 SOL from /);
    assert.match(listed, /Stake accounts /);
    assert.equal(listed.match(/explorer\.solana\.com\/address\//g).length, 5);

    const many = [];
    for (let i = 1; i <= 13; i += 1) {
      many.push(cooling({
        withdrawer: wallet,
        stake: 1_000_000_000_000n,
        pubkey: encodeBase58(Buffer.alloc(32, i))
      }));
    }
    const folded = leavingText({ epoch: EPOCH, accounts: many });
    assert.match(folded, /across 13 stake accounts/);
    assert.equal(folded.match(/explorer\.solana\.com\/address\//g).length, 1);
  });
});

describe("leavingSummary", () => {
  const wallet = "HeuHoyDzC4CaS18k2tCZ6i8F7r7Tic8as158FTXcafYE";
  const stakeA = "Stake11111111111111111111111111111111111111";
  const stakeB = "SysvarC1ock11111111111111111111111111111111";

  function cooling({ withdrawer, stake, deactivation = EPOCH, pubkey, activation = 1000n }) {
    return {
      pubkey,
      slice: slice({
        withdrawer: decodeBase58(withdrawer),
        stake,
        activation,
        deactivation
      })
    };
  }

  it("names pools on Check and keeps a smaller wallet as one total", () => {
    const text = leavingSummary({
      epoch: EPOCH,
      directory,
      cluster: "mainnet-beta",
      accounts: [
        cooling({ withdrawer: FOUNDATION, stake: 75_833_000_000n, pubkey: stakeA }),
        cooling({ withdrawer: wallet, stake: 400_000_000_000n, pubkey: stakeB })
      ]
    });
    assert.match(text, /Pools taking stake off:\n75\.833 SOL from the Foundation\./);
    assert.match(text, /Wallets taking stake off:\n400 SOL from 1 wallet\./);
    assert.doesNotMatch(text, /Stake account/);
    assert.doesNotMatch(text, new RegExp(wallet));
    assert.doesNotMatch(text, new RegExp(stakeA));
  });

  it("names a wallet on Check only when it is moving at least 1,000 SOL", () => {
    const text = leavingSummary({
      epoch: EPOCH,
      directory,
      cluster: "mainnet-beta",
      accounts: [cooling({ withdrawer: wallet, stake: 14_594_000_000_000n, pubkey: stakeB })]
    });
    assert.match(text, /^No pool is taking stake off\./);
    assert.match(text, new RegExp(`14,594 SOL from <a href="https:\\/\\/explorer\\.solana\\.com\\/address\\/${wallet}\\?cluster=mainnet-beta">${wallet}<\\/a>\\.`));
    assert.doesNotMatch(text, /Stake account/);
    assert.doesNotMatch(text, new RegExp(stakeB));
  });

  it("names a pool that is adding stake, without the stake-account list", () => {
    const text = leavingSummary({
      epoch: EPOCH,
      directory,
      accounts: [{
        pubkey: stakeA,
        slice: slice({
          withdrawer: decodeBase58(JITO),
          stake: 2_500_000_000_000n,
          activation: EPOCH
        })
      }]
    });
    assert.match(text, /Pools adding stake:\n2,500 SOL from Jito\./);
    assert.doesNotMatch(text, /Stake account/);
    assert.doesNotMatch(text, /taking stake off/);
  });
});

describe("pool directory", () => {
  it("reads a quoted registry row and keeps a saved copy of the pool list", () => {
    const parsed = directoryFromCsv([
      "short_name,type,group,category,public_key,long_name",
      `"JITO","W","JITO_POOL","POOLS","${JITO}","Jito, the pool"`
    ].join("\n"));
    assert.equal(parsed.withdrawers.get(decodeBase58(JITO).toString("hex")).name, "Jito");
    assert.ok(fallbackDirectory().withdrawers.size > 50);
  });
});
