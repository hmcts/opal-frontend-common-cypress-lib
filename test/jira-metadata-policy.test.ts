/**
 * @file Tests for Jira metadata policy validation across component and feature fixtures.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { validateJiraMetadataPolicy } from '../src/metadata/jira-metadata-policy';
import { checkNewTestsJiraMetadataCli } from '../src/metadata/jira-metadata-policy-cli';
import { createTempProjectRoot, removeTempProjectRoot, writeProjectFile } from './test-files';

const roots: string[] = [];

/**
 * Removes any temporary project roots created by the current test.
 *
 * @returns Nothing. Tracked roots are removed in place.
 */
function cleanupRoots(): void {
  while (roots.length > 0) {
    const root = roots.pop();

    if (root) {
      removeTempProjectRoot(root);
    }
  }
}

afterEach(cleanupRoots);
afterEach(() => vi.restoreAllMocks());

describe('Jira metadata policy validation', () => {
  it('accepts valid keys with digits in the project and the permitted component and E2E relationships', () => {
    const root = createTempProjectRoot('opal-cypress-jira-policy-');
    roots.push(root);
    writeProjectFile(
      root,
      'cypress/component/accounts.cy.ts',
      'it("corrects a balance", { tags: ["@JIRA-EPIC:PO-1", "@JIRA-DEFECT:A2B-42"] }, () => {});',
    );
    writeProjectFile(
      root,
      'cypress/e2e/payments.feature',
      '@JIRA-EPIC:OPAL-123\nFeature: Payments\n@JIRA-NFR:PO-1234\nScenario: Responds quickly',
    );

    const result = validateJiraMetadataPolicy({}, root);
    expect(result.tests).toHaveLength(2);
    expect(result.failures).toEqual([]);
  });

  it('fails JSON validation for every malformed value even alongside valid tags', () => {
    const root = createTempProjectRoot('opal-cypress-jira-policy-');
    roots.push(root);
    writeProjectFile(
      root,
      'cypress/component/accounts.cy.ts',
      [
        'describe("accounts", { tags: ["@JIRA-EPIC:po-1"] }, () => {',
        '  it("updates", { tags: ["@JIRA-STORY:PO-2", "@JIRA-STORY:PO-2:extra",',
        '    "@JIRA-DEFECT:", "@JIRA-NFR:P-3", "@JIRA-NFR:PO-4 extra"] }, () => {});',
        '});',
      ].join('\n'),
    );
    const output = vi.spyOn(console, 'log').mockImplementation(() => {});

    expect(checkNewTestsJiraMetadataCli(['--json'], root)).toBe(1);
    expect(JSON.parse(output.mock.calls[0]![0]).failures).toMatchObject([
      {
        filePath: 'cypress/component/accounts.cy.ts',
        line: 2,
        title: 'accounts > updates',
        missing: [],
        invalid: ['@JIRA-DEFECT:', '@JIRA-EPIC:po-1', '@JIRA-NFR:P-3', '@JIRA-NFR:PO-4 extra', '@JIRA-STORY:PO-2:extra'],
      },
    ]);
  });

  it('reports missing requirements and invalid tags separately for each scenario', () => {
    const root = createTempProjectRoot('opal-cypress-jira-policy-');
    roots.push(root);
    writeProjectFile(
      root,
      'cypress/e2e/payments.feature',
      [
        'Feature: Payments',
        '@JIRA-NFR:PO-12x',
        'Scenario: Slow payment',
        '@JIRA-EPIC:PO-1 @JIRA-STORY:PO-2 @JIRA-DEFECT:1PO-3',
        'Scenario: Failed payment',
        '@JIRA-STORY:PO-2',
        'Scenario: Missing epic',
      ].join('\n'),
    );
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});

    expect(checkNewTestsJiraMetadataCli([], root)).toBe(1);
    expect(error).toHaveBeenCalledWith(
      '- cypress/e2e/payments.feature:3 [e2e] Slow payment | missing @JIRA-EPIC | invalid @JIRA-NFR:PO-12x',
    );
    expect(error).toHaveBeenCalledWith(
      '- cypress/e2e/payments.feature:5 [e2e] Failed payment | invalid @JIRA-DEFECT:1PO-3',
    );
    expect(error).toHaveBeenCalledWith('- cypress/e2e/payments.feature:7 [e2e] Missing epic | missing @JIRA-EPIC');
  });

  it('validates covered component and functional feature tests with excluded files', () => {
    const root = createTempProjectRoot('opal-cypress-jira-policy-');
    roots.push(root);

    writeProjectFile(
      root,
      'cypress/component/accounts.cy.ts',
      [
        'const buildTags = (...tags: string[]) => tags;',
        '',
        'describe("accounts", () => {',
        '  it("valid component", { tags: buildTags("@JIRA-EPIC:PO-100", "@JIRA-STORY:PO-200") }, () => {});',
        '  it("missing relationship", { tags: ["@JIRA-EPIC:PO-100"] }, () => {});',
        '});',
      ].join('\n'),
    );
    writeProjectFile(
      root,
      'cypress/e2e/functional/opal/features/payments.feature',
      [
        'Feature: Payments',
        '',
        '@JIRA-EPIC:PO-300',
        'Scenario: Missing story',
        '  Given I pay a fine',
        '',
        '@JIRA-EPIC:PO-301 @JIRA-STORY:PO-302',
        'Scenario Outline: Valid outline',
        '  Given I pay a fine',
        'Examples: Happy path',
        '  | amount |',
        '  | 100    |',
      ].join('\n'),
    );
    writeProjectFile(
      root,
      'cypress/e2e/functional/opal/features/reciprocalMaintenance/dummyTest.feature',
      [
        'Feature: Dummy',
        '',
        'Scenario: Ignored placeholder',
        '  Given I do nothing',
      ].join('\n'),
    );

    const result = validateJiraMetadataPolicy(
      {
        excludedFeatureFiles: ['cypress/e2e/functional/opal/features/reciprocalMaintenance/dummyTest.feature'],
        featureRoot: 'cypress/e2e/functional/opal/features',
      },
      root,
    );

    expect(result.tests.map((test) => ({ file: test.filePath, title: test.title }))).toEqual([
      { file: 'cypress/component/accounts.cy.ts', title: 'accounts > valid component' },
      { file: 'cypress/component/accounts.cy.ts', title: 'accounts > missing relationship' },
      { file: 'cypress/e2e/functional/opal/features/payments.feature', title: 'Missing story' },
      { file: 'cypress/e2e/functional/opal/features/payments.feature', title: 'Valid outline [Examples 1: Happy path]' },
    ]);
    expect(result.failures.map((failure) => ({ missing: failure.missing, title: failure.title }))).toEqual([
      { missing: ['@JIRA-STORY or @JIRA-DEFECT'], title: 'accounts > missing relationship' },
      { missing: ['@JIRA-STORY or @JIRA-NFR or @JIRA-DEFECT'], title: 'Missing story' },
    ]);
  });
});
