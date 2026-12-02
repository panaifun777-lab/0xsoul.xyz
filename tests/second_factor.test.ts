/**
 * 强确认档（STRONG）secondFactor 分支测试：
 *  - 无 secondFactor：approve 返回 PENDING，不执行
 *  - 有 secondFactor：approve 执行并返回 EXECUTED
 */
import { strict as assert } from 'assert';
import { ConfirmationService, AcceptAllApprover } from '../src/mcp/confirmation';
import type { TradePreviewResponse } from '../src/mcp/server';

async function runTests() {
  console.log('=== Running STRONG-tier secondFactor Tests ===');

  const policy = {
    exemptSingleSol: 0.1,
    dailyCumulativeSol: 10,
    strongSingleSol: 1.0,
    forcedStrongTypes: ['sell', 'graduate', 'transfer', 'config'],
    forcedSoftTypes: [],
    validityMs: 60_000,
    slippageWarnPct: 5,
    allConfirm: false,
  };

  const service = new ConfirmationService({ policy, approver: new AcceptAllApprover(), sweepMs: 1000 });

  let executed = 0;
  const executor = (preview: TradePreviewResponse) => {
    executed += 1;
    return { status: 'CONFIRMED', result: { executedMint: preview.mint }, txid: 'mock_tx_second_factor' };
  };

  const makePreview = (): TradePreviewResponse => ({
    requestId: `req_sf_${Math.random().toString(36).substring(2, 10)}`,
    mint: 'TestMint111111111111111111111111111111111',
    isBuy: true,
    solAmount: 1.5,
    tokenAmount: Math.floor(1.5 / 0.000000038),
    estimatedPriceSol: 0.000000038,
    slippagePct: 1.0,
    jitoTipSol: 0.001,
    note: 'STRONG tier secondFactor test',
    agentIndex: 0,
    expiresAt: Date.now() + 60_000,
    riskEvaluation: { allowed: true, capUsagePct: 10 },
  });

  const submitted = await service.submit(makePreview(), 'buy', executor);
  assert.equal(submitted.status, 'PENDING', 'STRONG 档应进入待确认队列');
  assert.equal(submitted.intent?.tier, 'STRONG', '1.5 SOL 应判为 STRONG 档');
  const requestId = submitted.intent!.requestId;

  const withoutFactor = await service.approve(requestId, 'any-signature', executor);
  assert.equal(withoutFactor.ok, false, '无 secondFactor 不应批准');
  assert.equal(withoutFactor.status, 'PENDING', '无 secondFactor 应保持 PENDING');
  assert.equal(executed, 0, '无 secondFactor 不应执行交易');
  assert.ok(service.getPending(requestId), '无 secondFactor 时意图应仍留在待确认队列');

  const withFactor = await service.approve(requestId, 'any-signature', executor, {
    secondFactor: 'biometric-token',
  });
  assert.equal(withFactor.ok, true, '有 secondFactor 应批准');
  assert.equal(withFactor.status, 'EXECUTED', '有 secondFactor 应执行');
  assert.equal(executed, 1, '有 secondFactor 应恰好执行一次');
  assert.equal(service.getPending(requestId), undefined, '执行后应从待确认队列移除');

  service.dispose();
  console.log('ALL SECOND FACTOR TESTS PASSED!');
}

runTests().catch((err) => {
  console.error('Test failed:', err);
  process.exit(1);
});
