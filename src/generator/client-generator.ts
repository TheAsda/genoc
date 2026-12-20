import type { AnalyzedOperation } from '../analyzer/path-analyzer.js';
import type {
  AnalyzedSecurityCall,
  AnalyzedSpec,
  FinishedOperation,
  SecuritySchemeTypeDeclaration,
} from '../analyzer/types.js';
import type { GeneratorConfig } from '../types/client.js';
import { DEFAULT_RUNTIME_IMPORT_PATH, makeHeader } from '../utils/generator-helpers.js';
import {
  clientImportedNames,
  clientValueImports,
  errorStatusCodes,
  getErrorType,
  getSuccessType,
  operationEmissions,
} from '../utils/operation-naming.js';
import { escapeStringLiteral, isPropertyIdentifier } from '../utils/string.js';
import { renderContracts } from './contracts-generator.js';
import { generateMethod, pathParameterBindings } from './method-generator.js';

function collectImportTypes(operations: AnalyzedOperation[]): string[] {
  const types = new Set<string>();

  for (const op of operations) {
    for (const name of clientImportedNames(op)) {
      types.add(name);
    }
  }

  // oxlint-disable-next-line unicorn/no-array-sort
  return [...types].sort();
}

/**
 * Render the `security` option value for a call: `[[call, …], …]` — an
 * OR-list of AND-lists, each call naming its scheme and pointing at the
 * file-level scheme const. Returns `undefined` for public operations (option
 * omitted) and when any scheme name is missing from the declared schemes
 * (unreachable post-validation; degrades to omission rather than emitting a
 * dangling reference).
 */
function buildSecurityExpression(
  requirements: AnalyzedSecurityCall[][],
  schemeConsts: Map<string, SecuritySchemeTypeDeclaration>
): string | undefined {
  if (requirements.length === 0) {
    return undefined;
  }
  const alternatives: string[] = [];
  for (const requirement of requirements) {
    const calls: string[] = [];
    for (const call of requirement) {
      const scheme = schemeConsts.get(call.schemeName);
      if (scheme === undefined) {
        return undefined;
      }
      const scopes = call.scopes.map((scope) => `'${escapeStringLiteral(scope)}'`).join(', ');
      calls.push(
        `{ schemeName: '${escapeStringLiteral(call.schemeName)}', scopes: [${scopes}], scheme: ${scheme.constName} }`
      );
    }
    alternatives.push(`[${calls.join(', ')}]`);
  }
  return `[${alternatives.join(', ')}]`;
}

function needsHeaderSerialization(op: FinishedOperation): boolean {
  return op.headerParams.some((param) => param.finishedType !== 'string');
}

function buildClientMethodBody(
  op: FinishedOperation,
  bindings: Map<string, string>,
  schemeConsts: Map<string, SecuritySchemeTypeDeclaration>
): string {
  const successType = getSuccessType(op);
  const emissions = operationEmissions(op);
  const successes = op.responses.filter((r) => r.isSuccess);
  const allowsStream = successes.some((r) => r.isBinary);
  const requiresStream = allowsStream && successes.every((r) => r.isBinary);

  const urlTemplate = op.path.replace(/\{([^{}]+)\}|[\\`$]/g, (match, name: string | undefined) => {
    if (name === undefined) return '\\' + match;
    const binding = bindings.get(name);
    return binding === undefined ? match : `\${encodeURIComponent(String(${binding}))}`;
  });

  const urlExpr = `\`${urlTemplate}\``;

  const errorCheckLines: string[] = [];
  // Numeric response keys precede range keys in Object.entries order.
  for (const statusError of emissions.statusErrors) {
    const start = statusError.rangeStart;
    if (start !== undefined) {
      errorCheckLines.push(
        `if (result.status >= ${start} && result.status < ${start + 100}) throw new ApiError(result.status, result.data as ${statusError.name}, result.message ?? \`Request failed with status \${result.status}\`);`
      );
      continue;
    }
    errorCheckLines.push(
      `if (result.status === ${statusError.status}) throw new ApiError(${statusError.status}, result.data as ${statusError.name}, result.message ?? \`Request failed with status ${statusError.status}\`);`
    );
  }
  if (emissions.defaultError !== undefined) {
    errorCheckLines.push(
      `throw new DefaultApiError(result.status, result.data as ${emissions.defaultError}, result.message ?? \`Request failed with status \${result.status}\`);`
    );
  } else {
    errorCheckLines.push(
      'throw new UnspecifiedApiError(result.status, result.data, result.message ?? `Request failed with status ${result.status}`);'
    );
  }

  const buildTryCatch = (opts: string): string[] => {
    const block: string[] = [];
    block.push('try {');
    block.push(
      `  const result = await requester<${successType}>("${op.method.toUpperCase()}", ${urlExpr}, ${opts});`
    );
    block.push('  if (result instanceof ErrorResponse) {');
    for (const check of errorCheckLines) {
      block.push(`    ${check}`);
    }
    block.push('  }');
    if (requiresStream) {
      block.push('  if (!(result instanceof StreamResponse)) {');
      block.push('    throw new RequesterFailError(new Error("Expected stream response"));');
      block.push('  }');
    } else if (!allowsStream) {
      block.push('  if (result instanceof StreamResponse) {');
      block.push('    throw new RequesterFailError(new Error("Unexpected stream response"));');
      block.push('  }');
    }
    block.push('  return result;');
    block.push('} catch (error) {');
    block.push('  if (error instanceof UnspecifiedApiError) throw error;');
    block.push('  if (error instanceof ApiError) throw error;');
    block.push('  throw new RequesterFailError(error);');
    block.push('}');
    return block;
  };

  const opts: string[] = [];
  if (op.queryParams.length > 0) {
    opts.push('query');
  }
  if (op.requestBody) {
    opts.push('body');
  }
  if (op.headerParams.length > 0) {
    opts.push(needsHeaderSerialization(op) ? 'headers: serializeHeaders(headers)' : 'headers');
  }

  const securityExpression = buildSecurityExpression(op.securityRequirements, schemeConsts);
  if (securityExpression !== undefined) {
    opts.push(`security: ${securityExpression}`);
  }

  const lines: string[] = [];

  if (op.requestBody?.isMultipart && op.fileUploadProperties !== undefined) {
    const bodyRequired = op.requestBody.required;

    const formDataLines: string[] = [];
    formDataLines.push('const formData = new FormData();');
    for (const prop of op.fileUploadProperties) {
      const key = JSON.stringify(prop.name);
      const value = isPropertyIdentifier(prop.name) ? `body.${prop.name}` : `body[${key}]`;
      if (prop.kind === 'file') {
        if (prop.required) {
          formDataLines.push(`formData.append(${key}, ${value}.data, ${value}.filename);`);
        } else {
          formDataLines.push(
            `if (${value} !== undefined) formData.append(${key}, ${value}.data, ${value}.filename);`
          );
        }
      } else if (prop.kind === 'file-array') {
        formDataLines.push(
          `if (${value} !== undefined) { for (const file of ${value}) { formData.append(${key}, file.data, file.filename); } }`
        );
      } else if (prop.kind === 'json-field') {
        // Non-string field (object/array/number/boolean…): FormData would
        // coerce it to "[object Object]", so serialize it as JSON.
        if (prop.required) {
          formDataLines.push(`formData.append(${key}, JSON.stringify(${value}));`);
        } else {
          formDataLines.push(
            `if (${value} !== undefined) formData.append(${key}, JSON.stringify(${value}));`
          );
        }
      } else if (prop.kind === 'mixed-field') {
        formDataLines.push(
          `if (${value} !== undefined && ${value} !== null) formData.append(${key}, typeof ${value} === "string" ? ${value} : JSON.stringify(${value}));`
        );
      } else if (prop.kind === 'field-nullable') {
        // Nullable string field: append the string when present; `null` has
        // no FormData representation, so it is skipped (`string | null` does
        // not satisfy FormData's `string | Blob`).
        formDataLines.push(
          `if (${value} !== undefined && ${value} !== null) formData.append(${key}, ${value});`
        );
      } else {
        formDataLines.push(`if (${value} !== undefined) formData.append(${key}, ${value});`);
      }
    }
    const bodyIdx = opts.indexOf('body');
    if (bodyIdx !== -1) opts[bodyIdx] = 'body: formData';

    if (bodyRequired) {
      lines.push(...formDataLines);
    } else {
      lines.push('if (body) {');
      for (const line of formDataLines) {
        lines.push(`  ${line}`);
      }
    }
  }

  if (requiresStream) {
    opts.push('expectStream: true');
  }

  const optsStr = opts.length > 0 ? `{ ${opts.join(', ')} }` : '{}';

  if (op.requestBody?.isMultipart && !op.requestBody.required) {
    for (const line of buildTryCatch(optsStr)) {
      lines.push(`  ${line}`);
    }
    lines.push('}');
    const fallbackOpts = opts.filter((o) => o !== 'body: formData' && o !== 'body');
    const fallbackOptsStr = fallbackOpts.length > 0 ? `{ ${fallbackOpts.join(', ')} }` : '{}';
    lines.push(...buildTryCatch(fallbackOptsStr));
    return lines.join('\n');
  }

  const tryCatchLines = buildTryCatch(optsStr);

  if (lines.length > 0) {
    lines.push(...tryCatchLines);
    return lines.join('\n');
  }

  return tryCatchLines.join('\n');
}

/**
 * Collect the scheme consts actually referenced by some operation's effective
 * security — spec declaration order preserved. Schemes no operation uses are
 * not emitted (dead weight in the client file).
 */
function collectUsedSchemeConsts(
  operations: FinishedOperation[],
  securitySchemeTypes: SecuritySchemeTypeDeclaration[]
): SecuritySchemeTypeDeclaration[] {
  const used = new Set<string>();
  for (const op of operations) {
    for (const requirement of op.securityRequirements) {
      for (const call of requirement) {
        used.add(call.schemeName);
      }
    }
  }
  return securitySchemeTypes.filter((scheme) => used.has(scheme.schemeName));
}

function buildClientFile(
  operations: FinishedOperation[],
  securitySchemeTypes: SecuritySchemeTypeDeclaration[],
  version: string,
  runtimeImportPath: string = DEFAULT_RUNTIME_IMPORT_PATH
): string {
  const lines: string[] = [];

  lines.push(makeHeader(version));

  const importTypes = collectImportTypes(operations);
  const valueImports = clientValueImports(operations);
  const typeImports = importTypes.filter((t) => !valueImports.includes(t));

  lines.push(`import { ${valueImports.join(', ')} } from './contracts.js';`);

  if (typeImports.length > 0) {
    lines.push(`import type { ${typeImports.join(', ')} } from './contracts.js';`);
  }

  const hasMultipart = operations.some((op) => op.requestBody?.isMultipart);
  if (hasMultipart) {
    lines.push('/* global FormData */');
  }

  lines.push(`import { decorateWithErrors } from '${runtimeImportPath}';`);
  lines.push(`import type { Requester } from '${runtimeImportPath}';`);
  lines.push('');
  lines.push(`export { isDefinedError } from '${runtimeImportPath}';`);
  lines.push(`export type { Requester } from '${runtimeImportPath}';`);

  if (operations.some(needsHeaderSerialization)) {
    lines.push('');
    lines.push('function serializeHeaders(headers: Record<string, unknown> | undefined) {');
    lines.push('  if (headers === undefined) return undefined;');
    lines.push('  return Object.fromEntries(Object.entries(headers)');
    lines.push('    .filter(([, value]) => value !== undefined)');
    lines.push('    .map(([key, value]) => [key, String(value)]));');
    lines.push('}');
  }

  const schemeConsts = new Map(securitySchemeTypes.map((scheme) => [scheme.schemeName, scheme]));
  const usedSchemes = collectUsedSchemeConsts(operations, securitySchemeTypes);
  if (usedSchemes.length > 0) {
    lines.push('');
    lines.push('/**');
    lines.push(
      ' * Security schemes (from `components.securitySchemes`) referenced by operations below.'
    );
    lines.push(
      ' * Passed to the requester via the `security` option — auth decisions stay in user land.'
    );
    lines.push(' */');
    for (const scheme of usedSchemes) {
      lines.push(`const ${scheme.constName} = ${scheme.constExpression};`);
    }
  }

  lines.push('');

  lines.push('export function createClient(requester: Requester) {');
  lines.push('  return {');

  for (let i = 0; i < operations.length; i++) {
    const op = operations[i];
    const bindings = pathParameterBindings(
      op,
      usedSchemes.map((scheme) => scheme.constName)
    );
    const method = generateMethod(op, bindings);

    if (method.jsDoc) {
      const indentedJsDoc = method.jsDoc
        .split('\n')
        .map((line) => `    ${line}`)
        .join('\n');
      lines.push(indentedJsDoc);
    }

    const body = buildClientMethodBody(op, bindings, schemeConsts);

    const sig = method.signature;
    const firstParen = sig.indexOf('(');
    const closeParenColon = sig.indexOf('): ');
    const params = sig.substring(firstParen + 1, closeParenColon);
    const returnType = sig.substring(closeParenColon + 3);
    const methodName = method.name;
    const errorType = getErrorType(op);

    const emissions = operationEmissions(op);
    const errorCodes = emissions.statusErrors.flatMap((e) =>
      errorStatusCodes(e, emissions.statusErrors)
    );
    const errorCodeArray =
      errorCodes.length > 0 ? `[${errorCodes.join(', ')}] as const` : '[] as const';

    const indentedBody = body
      .split('\n')
      .map((line) => '        ' + line)
      .join('\n');

    lines.push(
      `    ${methodName}: decorateWithErrors<(${params}) => ${returnType}, ${errorType}>(`
    );
    lines.push(`      async (${params}): ${returnType} => {`);
    lines.push(indentedBody);
    lines.push(`      },`);
    lines.push(`      ${errorCodeArray},`);
    lines.push(`    )${i < operations.length - 1 ? ',' : ''}`);
  }

  lines.push('  };');
  lines.push('}');
  lines.push('');
  lines.push('export type ApiClient = ReturnType<typeof createClient>;');

  return lines.join('\n');
}

/**
 * Generate the `index.ts` barrel file content: re-exports everything from the
 * generated contracts and client files.
 */
function buildIndexFile(version: string): string {
  const lines: string[] = [];

  lines.push(makeHeader(version));
  lines.push('');
  lines.push(`export * from './contracts.js';`);
  lines.push(`export * from './client.js';`);

  return lines.join('\n') + '\n';
}

/**
 * Render the client and index barrel files from the analyzed model.
 * Pure string assembly — reads ONLY the AnalyzedSpec plus config, never the
 * raw spec or a resolver.
 */
export function renderClient(
  analyzed: AnalyzedSpec,
  config: GeneratorConfig
): { client: string; index: string } {
  const runtimeImportPath = config.runtimeImportPath ?? DEFAULT_RUNTIME_IMPORT_PATH;

  const client = buildClientFile(
    analyzed.operations,
    analyzed.securitySchemeTypes,
    analyzed.specVersion,
    runtimeImportPath
  );

  const index = buildIndexFile(analyzed.specVersion);

  return { client, index };
}

/**
 * Generate the contracts, client, and index barrel file content from the
 * analyzed model. Thin orchestration over the two renderers.
 */
export function generateOutput(
  analyzed: AnalyzedSpec,
  config: GeneratorConfig
): { contracts: string; client: string; index: string } {
  const runtimeImportPath = config.runtimeImportPath ?? DEFAULT_RUNTIME_IMPORT_PATH;
  const contracts = renderContracts(analyzed, runtimeImportPath);
  const { client, index } = renderClient(analyzed, config);
  return { contracts, client, index };
}
