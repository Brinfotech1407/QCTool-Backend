import { QcTestsService } from '../qc-tests/qc-tests.service';
import { PrismaService } from '../prisma/prisma.service';
import { RuleEngineService } from '../rule-engine/rule-engine.service';
import { RuleType } from '@prisma/client';

describe('Finished-goods QC eligibility', () => {
  const db = { batchTest: { findMany: jest.fn() } };
  const qc = new QcTestsService(
    db as unknown as PrismaService,
    new RuleEngineService(),
  );
  const batch = { id: 'batch', grade: 'Cu-DHP', gradeId: 'Cu-DHP' };
  const item = (tests: unknown[], condition = 'Soft') => ({
    qty: 100,
    od: 10,
    wt: 1,
    length: 6,
    condition,
    qcTests: [{ status: 'PASS', tests }],
  });
  const result = (
    ruleId: string,
    fieldKey: string | null = null,
    status = 'PASS',
  ) => ({ ruleId, fieldKey, status });
  const parameter = (id: string, ruleType?: RuleType, config = {}) => ({
    id,
    name: id,
    defaultCriteria: { minValue: 0, maxValue: 10 },
    ...(ruleType ? { ruleDefinition: { ruleType, ruleConfig: config } } : {}),
  });
  const configure = (...parameters: unknown[]) =>
    db.batchTest.findMany.mockResolvedValue([
      { test: { category: { name: 'Tests', sequence: 1 }, parameters } },
    ]);
  it('rejects a partial PASS record missing an applicable rule', async () => {
    configure(parameter('one'), parameter('two'));
    expect(
      await qc.salesItemEligibility(db as never, batch, item([result('one')])),
    ).toBe(false);
    expect(
      await qc.salesItemEligibility(
        db as never,
        batch,
        item([result('one'), result('two')]),
      ),
    ).toBe(true);
  });
  it('requires each dynamic field and rejects failed observations', async () => {
    configure(
      parameter('dimensions', RuleType.GENERIC_CONDITION, {
        fields: [{ name: 'OD' }, { name: 'WT' }],
      }),
    );
    expect(
      await qc.salesItemEligibility(
        db as never,
        batch,
        item([result('dimensions', 'OD')]),
      ),
    ).toBe(false);
    expect(
      await qc.salesItemEligibility(
        db as never,
        batch,
        item([result('dimensions', 'OD'), result('dimensions', 'WT', 'FAIL')]),
      ),
    ).toBe(false);
    expect(
      await qc.salesItemEligibility(
        db as never,
        batch,
        item([result('dimensions', 'OD'), result('dimensions', 'WT')]),
      ),
    ).toBe(true);
  });
  it('handles hard-drawn elongation exemption while enforcing required mechanical fields', async () => {
    configure(
      parameter('mechanical', RuleType.MECHANICAL_PROPERTIES, {
        flatteningRequired: true,
      }),
    );
    const results = [
      result('mechanical', 'tensile'),
      result('mechanical', 'elongation', 'N/A'),
      result('mechanical', 'flattening'),
    ];
    expect(
      await qc.salesItemEligibility(
        db as never,
        batch,
        item(results, 'Hard Drawn'),
      ),
    ).toBe(true);
    expect(
      await qc.salesItemEligibility(db as never, batch, item(results, 'Soft')),
    ).toBe(false);
    expect(
      await qc.salesItemEligibility(
        db as never,
        batch,
        item(results.slice(0, 2), 'Hard Drawn'),
      ),
    ).toBe(false);
  });
  it('allows only the supported residue N/A exemption', async () => {
    configure(
      parameter('Residue', RuleType.TEXT_NUMERIC, {
        statement: 'Residue evaporation test',
      }),
    );
    expect(
      await qc.salesItemEligibility(
        db as never,
        batch,
        item([result('Residue', null, 'N/A')]),
      ),
    ).toBe(true);
    configure(parameter('Thickness'));
    expect(
      await qc.salesItemEligibility(
        db as never,
        batch,
        item([result('Thickness', null, 'N/A')]),
      ),
    ).toBe(false);
  });
});
