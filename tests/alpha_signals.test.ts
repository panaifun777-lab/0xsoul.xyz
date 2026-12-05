import { strict as assert } from 'node:assert';
import { GangSoulGateway } from '../src/gateway/server';

const gw = Object.create(GangSoulGateway.prototype) as any;

function setStates(curveSource: 'onchain' | 'seed', arcSource: 'onchain' | 'seed') {
  gw.curveState = {
    source: curveSource,
    totalRaisedSol: 12.5,
    graduationTargetSol: 50,
    bondingCurveProgressPercent: 25,
    isGraduated: false,
    ...(curveSource === 'seed' ? { fallbackReason: 'curve seed reason' } : {}),
  };
  gw.arcState = {
    source: arcSource,
    contractAddress: '0x0000000000000000000000000000000000000001',
    chainId: 5042,
    name: '0x.SOUL',
    symbol: 'GSOUL',
    decimals: 18,
    totalSupplyRaw: '1073000000000000000000000000',
    totalSupplyTokens: 1073000000,
    totalSupplyFormatted: '1073000000',
    plannedTotalSupplyTokens: 1073000000,
    ...(arcSource === 'seed' ? { fallbackReason: 'arc seed reason' } : {}),
  };
}

function realCount(signals: any[]): number {
  return signals.filter((s) => s.signalType !== 'INSUFFICIENT_REAL_DATA').length;
}

/* ---- 1. onchain 双源：按 count 返回条数，前两条为真实数据，其余标为不足 ---- */
setStates('onchain', 'onchain');
for (const count of [1, 2, 3, 5]) {
  const signals = gw.buildAlphaSignals(count);
  assert.equal(signals.length, count, `buildAlphaSignals(${count}) 条数`);
  assert.equal(realCount(signals), Math.min(count, 2), `buildAlphaSignals(${count}) 真实条数`);
}
const s1 = gw.buildAlphaSignals(1)[0];
assert.equal(s1.signalType, 'BONDING_CURVE_PROGRESS');
assert.equal(s1.confidenceScore, 0.9);
assert.equal(s1.smartMoneyInflowSol, 12.5);
assert.deepEqual(s1.recommendedBuyRange, [0, 0]);
const s2 = gw.buildAlphaSignals(2);
assert.equal(s2[1].signalType, 'TOKEN_SUPPLY_ONCHAIN');
assert.equal(s2[1].symbol, 'GSOUL');
assert.equal(s2[1].confidenceScore, 0.9);
assert.equal(s2[1].smartMoneyInflowSol, 0);
const s3 = gw.buildAlphaSignals(3);
assert.equal(s3[2].signalType, 'INSUFFICIENT_REAL_DATA');
assert.equal(s3[2].confidenceScore, 0);
const metaFull = gw.alphaSignalDeliveryMeta(5);
assert.equal(metaFull.hasRealData, true);
assert.equal(metaFull.dataSource, 'onchain');
assert.equal(metaFull.deliveredCount, 2);
assert.equal(metaFull.requestedCount, 5);
assert.equal(metaFull.partialDelivery, true);

/* ---- 2. thoughtHash 确定性：generatedAt / 数值变化不影响，身份变化会改变 ---- */
const h1 = gw.buildThoughtHash(s1);
assert.equal(gw.buildThoughtHash({ ...s1, generatedAt: 999999999 }), h1);
assert.equal(gw.buildThoughtHash({ ...s1, smartMoneyInflowSol: 999 }), h1);
assert.notEqual(gw.buildThoughtHash({ ...s1, signalType: 'TAMPERED' }), h1);

/* ---- 3. 双 seed：拒绝交付（hasRealData=false），信号置信度降级为 0.3 ---- */
setStates('seed', 'seed');
const metaSeed = gw.alphaSignalDeliveryMeta(2);
assert.equal(metaSeed.hasRealData, false);
assert.equal(metaSeed.dataSource, 'seed');
assert.equal(metaSeed.deliveredCount, 0);
assert.equal(metaSeed.partialDelivery, true);
assert.match(metaSeed.fallbackReason, /curve seed reason/);
assert.match(metaSeed.fallbackReason, /arc seed reason/);
const seedSignals = gw.buildAlphaSignals(2);
assert.equal(seedSignals[0].confidenceScore, 0.3);
assert.equal(seedSignals[1].confidenceScore, 0.3);

/* ---- 4. 单源 seed：可交付但 dataSource=seed / partialDelivery=true ---- */
setStates('onchain', 'seed');
const metaPartial = gw.alphaSignalDeliveryMeta(2);
assert.equal(metaPartial.hasRealData, true);
assert.equal(metaPartial.dataSource, 'seed');
assert.equal(metaPartial.deliveredCount, 1);
assert.equal(metaPartial.partialDelivery, true);
assert.equal(gw.buildAlphaSignals(2)[1].confidenceScore, 0.3);

console.log('✅ alpha_signals 测试全部通过');
