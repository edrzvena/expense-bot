/**
 * Evaluates parsing & tool-calling accuracy against the real LLM (provider from LLM_PROVIDER).
 *
 *   npm run eval
 *
 * Each case in eval/cases.json runs through the same agent as the bot (in-memory repo, date
 * pinned to 12 Dec 2026 so "kemarin" is deterministic). It grades actions, not reply wording:
 * which tool was called, what was saved, and the amounts.
 *
 * Quota note: one case = 1-2 requests, so a full run uses ~50-90 requests. That exceeds the
 * Gemini free tier's daily limit. Set the delay between cases with EVAL_DELAY_MS (default 4000 ms).
 */
import 'dotenv/config';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { runAgent } from '../src/agent.js';
import { jakartaDate } from '../src/dates.js';
import { InMemoryExpenseRepo } from '../src/db/memory.js';
import { createLlmClient } from '../src/llm/factory.js';
import { GROQ_DEFAULT_MODEL } from '../src/llm/groq.js';
import type { FunctionCallPart, GenerateRequest, LlmClient, LlmResponse } from '../src/llm/types.js';
import { evalCasesSchema, gradeCase, type EvalCase, type Grade } from './grade.js';

const EVAL_NOW = new Date('2026-12-12T03:00:00Z');
const EVAL_USER = 1;

/** Wraps the real LLM to record every tool call the model requests. */
class RecordingLlm implements LlmClient {
  readonly toolCalls: FunctionCallPart[] = [];
  constructor(private readonly inner: LlmClient) {}

  async generate(request: GenerateRequest): Promise<LlmResponse> {
    const response = await this.inner.generate(request);
    this.toolCalls.push(...response.functionCalls);
    return response;
  }
}

async function seed(repo: InMemoryExpenseRepo): Promise<void> {
  await repo.insert(EVAL_USER, [
    { description: 'kopi', amountIdr: 18_000, category: 'makan_minum', spentOn: '2026-12-11' },
    { description: 'gojek', amountIdr: 23_000, category: 'transportasi', spentOn: '2026-12-09' },
    { description: 'listrik', amountIdr: 350_000, category: 'tagihan', spentOn: '2026-11-25' },
  ]);
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

interface CaseResult {
  input: string;
  type: string;
  grade: Grade;
  llmCalls: number;
  inputTokens: number;
  outputTokens: number;
  error?: string;
}

async function runCase(testCase: EvalCase, llm: LlmClient): Promise<CaseResult> {
  const repo = new InMemoryExpenseRepo();
  await seed(repo);
  const recorder = new RecordingLlm(llm);
  const base = { input: testCase.input, type: testCase.expect.type };

  try {
    const result = await runAgent(
      { llm: recorder, repo, confirmAboveIdr: 1_000_000, now: () => EVAL_NOW },
      { userId: EVAL_USER, text: testCase.input },
    );
    // Only count what this case saved, not the seed data.
    const seeded = 3;
    const all = await repo.listRecent(EVAL_USER, 1000);
    const saved = all.slice(0, Math.max(0, all.length - seeded));

    const grade = gradeCase(
      testCase,
      {
        saved,
        needsConfirmation: result.effects.needsConfirmation,
        rejected: result.effects.rejected,
        toolCalls: recorder.toolCalls,
        reply: result.reply,
      },
      jakartaDate(EVAL_NOW),
    );
    return {
      ...base,
      grade,
      llmCalls: result.llmCalls,
      inputTokens: result.usage.inputTokens,
      outputTokens: result.usage.outputTokens,
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return {
      ...base,
      grade: { pass: false, amountOk: null, categoryOk: null, reason: 'error while running' },
      llmCalls: 0,
      inputTokens: 0,
      outputTokens: 0,
      error: message,
    };
  }
}

const pct = (n: number, total: number) => (total === 0 ? 'n/a' : `${((n / total) * 100).toFixed(0)}% (${n}/${total})`);

async function main(): Promise<void> {
  const provider = process.env.LLM_PROVIDER || 'groq';
  if (provider !== 'groq' && provider !== 'gemini') {
    console.error('LLM_PROVIDER must be groq or gemini.');
    process.exit(1);
  }
  const keyName = provider === 'gemini' ? 'GEMINI_API_KEY' : 'GROQ_API_KEY';
  const apiKey = process.env[keyName];
  if (!apiKey) {
    console.error(`${keyName} is not set.`);
    process.exit(1);
  }
  const model =
    provider === 'gemini'
      ? process.env.GEMINI_MODEL || 'gemini-3.8-flash'
      : process.env.GROQ_MODEL || GROQ_DEFAULT_MODEL;
  const delayMs = Number(process.env.EVAL_DELAY_MS ?? 4000);

  const raw = JSON.parse(await readFile(new URL('./cases.json', import.meta.url), 'utf8')) as unknown;
  const cases = evalCasesSchema.parse(raw);
  const llm = createLlmClient({ provider, apiKey, model });

  console.log(`Evaluating ${cases.length} cases with model ${model}\n`);
  const results: CaseResult[] = [];
  for (const [index, testCase] of cases.entries()) {
    const result = await runCase(testCase, llm);
    results.push(result);
    console.log(`${result.grade.pass ? 'PASS' : 'FAIL'}  [${result.type}] ${result.input}${result.grade.reason ? `  → ${result.grade.reason}` : ''}${result.error ? `  (${result.error})` : ''}`);
    if (index < cases.length - 1) await sleep(delayMs);
  }

  const passed = results.filter((r) => r.grade.pass).length;
  const amountCases = results.filter((r) => r.grade.amountOk !== null);
  const categoryCases = results.filter((r) => r.grade.categoryOk !== null);

  console.log('\n=== Summary ===');
  console.log(`Overall pass      : ${pct(passed, results.length)}`);
  console.log(`Correct amount    : ${pct(amountCases.filter((r) => r.grade.amountOk).length, amountCases.length)}`);
  console.log(`Correct category  : ${pct(categoryCases.filter((r) => r.grade.categoryOk).length, categoryCases.length)}`);
  for (const type of ['record', 'confirm', 'nosave', 'question', 'chat']) {
    const group = results.filter((r) => r.type === type);
    console.log(`  ${type.padEnd(9)}: ${pct(group.filter((r) => r.grade.pass).length, group.length)}`);
  }
  const tokensIn = results.reduce((sum, r) => sum + r.inputTokens, 0);
  const tokensOut = results.reduce((sum, r) => sum + r.outputTokens, 0);
  console.log(`Tokens            : ${tokensIn} input, ${tokensOut} output (${results.reduce((s, r) => s + r.llmCalls, 0)} calls)`);

  await mkdir(new URL('./results/', import.meta.url), { recursive: true });
  const file = new URL(`./results/${new Date().toISOString().replace(/[:.]/g, '-')}.json`, import.meta.url);
  await writeFile(file, JSON.stringify({ model, passed, total: results.length, results }, null, 2));
  console.log(`\nFull results saved to eval/results/ (not committed).`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
