/**
 * LLM tool definitions for corporate-taxid-checker-js.
 *
 * These follow the OpenAI/Anthropic function-calling JSON Schema format
 * and can be passed directly to any LLM that supports tool use.
 *
 * @example
 * ```typescript
 * import { taxIdTools } from 'corporate-taxid-checker-js/tools';
 *
 * // Pass to OpenAI
 * const response = await openai.chat.completions.create({
 *     model: 'gpt-4',
 *     messages,
 *     tools: taxIdTools.map(t => ({ type: 'function', function: t })),
 * });
 *
 * // Pass to Anthropic
 * const response = await anthropic.messages.create({
 *     model: 'claude-sonnet-4-20250514',
 *     messages,
 *     tools: taxIdTools.map(t => ({
 *         name: t.name,
 *         description: t.description,
 *         input_schema: t.parameters,
 *     })),
 * });
 * ```
 */

export interface ToolParameterSchema {
    type: string;
    description: string;
    enum?: string[];
    items?: {
        type: string;
        properties?: Record<string, ToolParameterSchema>;
        required?: string[];
        additionalProperties?: boolean;
    };
    default?: unknown;
    minimum?: number;
    maximum?: number;
}

export interface ToolDefinition {
    name: TaxIdToolName;
    description: string;
    parameters: {
        type: 'object';
        properties: Record<string, ToolParameterSchema>;
        required: string[];
    };
}

export type TaxIdToolName =
    | 'validateTaxId'
    | 'validateTaxIds'
    | 'getSupportedCountries'
    | 'isCountrySupported'
    | 'getTaxIdInfo'
    | 'sanitize'
    | 'maskTaxId';

/**
 * Server-side options passed to a tool executor. Secrets and transport controls
 * (`abrGuid`, `endpoint`, `endpointHeaders`, `fetch`, `signal`) are intentionally
 * excluded from the LLM-facing JSON schemas and ignored if supplied in tool args.
 */
export interface ToolExecutionOptions {
    /** Allow LLM calls to request online registry lookups. Default true. */
    allowOnline?: boolean;
    /** Default strict mode when not specified by the tool call. */
    strict?: boolean;
    timeoutMs?: number;
    retries?: number;
    endpoint?: string;
    endpointHeaders?: Record<string, string>;
    fetch?: typeof fetch;
    signal?: AbortSignal;
    abrGuid?: string;
    /** Upper bound on concurrency for `validateTaxIds`. */
    maxConcurrency?: number;
    /** Upper bound on batch size for `validateTaxIds`. */
    maxItems?: number;
}

export interface ToolHandlerValidateOptions {
    online?: boolean;
    strict?: boolean;
    timeoutMs?: number;
    retries?: number;
    endpoint?: string;
    endpointHeaders?: Record<string, string>;
    fetch?: typeof fetch;
    signal?: AbortSignal;
    abrGuid?: string;
    concurrency?: number;
    maxItems?: number;
}

export interface TaxIdToolHandlers {
    validateTaxId: (countryCode: string, taxId: string, options?: ToolHandlerValidateOptions) => Promise<unknown>;
    validateTaxIds: (items: Array<{ countryCode: string; taxId: string }>, options?: ToolHandlerValidateOptions) => Promise<unknown>;
    getSupportedCountries: () => string[];
    isCountrySupported: (countryCode: string) => boolean;
    getTaxIdInfo: (countryCode: string) => unknown;
    sanitize: (input: string) => [string, string | null];
    maskTaxId: (taxId: string, visibleCount?: number, maskChar?: string) => string;
}

export interface ToolExecutionError {
    error: 'UNKNOWN_TOOL' | 'INVALID_ARGUMENTS' | 'TOOL_ERROR';
    message: string;
}

export const taxIdTools: ToolDefinition[] = [
    {
        name: 'validateTaxId',
        description: 'Validate a tax identification number (TIN/VAT/EIN/GST) for a specific country. Checks the format against known regex patterns and, where available, verifies the checksum. Set online (or onlineCheckRequired) to true to also verify against the country\'s official government endpoint (slower, requires network access).',
        parameters: {
            type: 'object',
            properties: {
                countryCode: {
                    type: 'string',
                    description: 'ISO 3166-1 alpha-2 country code (e.g., "DE" for Germany, "US" for United States, "GB" for United Kingdom). Overseas territory codes like "GF" (French Guiana) and VIES alias "EL" (Greece) are automatically resolved.'
                },
                taxId: {
                    type: 'string',
                    description: 'The tax identification number to validate (e.g., "ATU62123456", "123-45-6789").'
                },
                online: {
                    type: 'boolean',
                    description: 'When true, also checks the official registry (EU VIES, Australian ABN Lookup) that the tax ID is actually registered, returning onlineStatus ("valid", "invalid", "unavailable", "not_supported", "skipped") and the registered name/address when available. Slower and requires network access. A registry outage reports "unavailable" and does not make isValid false. Default: false.',
                    default: false
                },
                onlineCheckRequired: {
                    type: 'boolean',
                    description: 'Deprecated alias for online.',
                    default: false
                },
                strict: {
                    type: 'boolean',
                    description: 'When true and online checking is enabled, treat unavailable or not_supported registry answers as invalid. Default: false.',
                    default: false
                }
            },
            required: ['countryCode', 'taxId']
        }
    },
    {
        name: 'validateTaxIds',
        description: 'Validate multiple tax IDs in a single call. Each item specifies a country code and tax ID. All validations run in parallel. Use this instead of calling validateTaxId multiple times.',
        parameters: {
            type: 'object',
            properties: {
                items: {
                    type: 'array',
                    description: 'Array of objects, each with a countryCode (ISO 3166-1 alpha-2) and taxId string.',
                    items: {
                        type: 'object',
                        properties: {
                            countryCode: {
                                type: 'string',
                                description: 'ISO 3166-1 alpha-2 country code.'
                            },
                            taxId: {
                                type: 'string',
                                description: 'The tax identification number to validate.'
                            }
                        },
                        required: ['countryCode', 'taxId'],
                        additionalProperties: false
                    }
                },
                online: {
                    type: 'boolean',
                    description: 'When true, also performs online registry verification for all items (bounded by concurrency). Default: false.',
                    default: false
                },
                onlineCheckRequired: {
                    type: 'boolean',
                    description: 'Deprecated alias for online.',
                    default: false
                },
                strict: {
                    type: 'boolean',
                    description: 'When true and online checking is enabled, treat unavailable or not_supported registry answers as invalid. Default: false.',
                    default: false
                },
                concurrency: {
                    type: 'number',
                    description: 'Maximum simultaneous registry lookups when online is true. Default: 5, max: 50.',
                    default: 5,
                    minimum: 1,
                    maximum: 50
                }
            },
            required: ['items']
        }
    },
    {
        name: 'getSupportedCountries',
        description: 'Returns a sorted list of all ISO 3166-1 alpha-2 country codes that this library can validate tax IDs for. Use this to check coverage before attempting validation.',
        parameters: {
            type: 'object',
            properties: {},
            required: []
        }
    },
    {
        name: 'isCountrySupported',
        description: 'Check whether a specific country code is supported for tax ID validation. Returns true for both direct country codes and overseas territory codes (e.g., "GF" for French Guiana maps to France).',
        parameters: {
            type: 'object',
            properties: {
                countryCode: {
                    type: 'string',
                    description: 'ISO 3166-1 alpha-2 country code to check (e.g., "DE", "US", "GF").'
                }
            },
            required: ['countryCode']
        }
    },
    {
        name: 'getTaxIdInfo',
        description: 'Get information about which tax ID types a country supports (e.g., VAT, TIN, EIN). Returns the label, type code, and whether checksum/online verification is available for each type. Useful for understanding what kinds of tax IDs a country uses before validation.',
        parameters: {
            type: 'object',
            properties: {
                countryCode: {
                    type: 'string',
                    description: 'ISO 3166-1 alpha-2 country code (e.g., "DE", "US").'
                }
            },
            required: ['countryCode']
        }
    },
    {
        name: 'sanitize',
        description: 'Clean and normalize a tax ID string by removing common separators (spaces, dashes, dots, slashes) and converting to uppercase. Use this to prepare user-entered tax IDs before validation.',
        parameters: {
            type: 'object',
            properties: {
                input: {
                    type: 'string',
                    description: 'Raw tax ID string to sanitize (e.g., "AT U62-123.456").'
                }
            },
            required: ['input']
        }
    },
    {
        name: 'maskTaxId',
        description: 'Mask a tax ID for safe display by replacing leading characters with a mask character, preserving only the last N alphanumeric characters. Non-alphanumeric separators (dashes, dots) are preserved in place. Example: maskTaxId("20-1234567-01", 4) returns "XX-XXXXXXX-01".',
        parameters: {
            type: 'object',
            properties: {
                taxId: {
                    type: 'string',
                    description: 'The tax ID to mask.'
                },
                visibleCount: {
                    type: 'number',
                    description: 'Number of trailing alphanumeric characters to keep visible. Default: 4.',
                    default: 4,
                    minimum: 0
                },
                maskChar: {
                    type: 'string',
                    description: 'Character used for masking. Default: "X".',
                    default: 'X'
                }
            },
            required: ['taxId']
        }
    }
];

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Builds an executable tool dispatcher for LLM tool-calling loops without
 * coupling `corporate-taxid-checker-js/tools` to the validator registry bundle.
 *
 * Server-side options (`abrGuid`, `endpoint`, `endpointHeaders`, `fetch`, `signal`,
 * `timeoutMs`, `retries`, `maxItems`, `maxConcurrency`) are taken exclusively from
 * `serverOptions`; any matching keys supplied by the model in `args` are ignored.
 */
export function createTaxIdToolExecutor(
    handlers: TaxIdToolHandlers,
    defaultOptions: ToolExecutionOptions = {}
): (name: string, args: unknown, options?: ToolExecutionOptions) => Promise<unknown> {
    return async (name: string, args: unknown, callOptions?: ToolExecutionOptions): Promise<unknown> => {
        const opts: ToolExecutionOptions = { ...defaultOptions, ...callOptions };
        const input = isRecord(args) ? args : {};

        const buildValidateOptions = (includeBulk: boolean): ToolHandlerValidateOptions => {
            const allowOnline = opts.allowOnline !== false;
            const requestedOnline = input.online === true || input.onlineCheckRequired === true;
            const resolved: ToolHandlerValidateOptions = {
                online: allowOnline && requestedOnline,
                strict: typeof input.strict === 'boolean' ? input.strict : opts.strict,
                timeoutMs: opts.timeoutMs,
                retries: opts.retries,
                endpoint: opts.endpoint,
                endpointHeaders: opts.endpointHeaders,
                fetch: opts.fetch,
                signal: opts.signal,
                abrGuid: opts.abrGuid,
            };
            if (includeBulk) {
                const maxConc = typeof opts.maxConcurrency === 'number' && opts.maxConcurrency > 0
                    ? Math.floor(opts.maxConcurrency)
                    : 50;
                if (typeof input.concurrency === 'number' && Number.isFinite(input.concurrency)) {
                    resolved.concurrency = Math.max(1, Math.min(Math.floor(input.concurrency), maxConc));
                } else if (opts.maxConcurrency !== undefined) {
                    resolved.concurrency = Math.min(5, maxConc);
                }
                if (opts.maxItems !== undefined) resolved.maxItems = opts.maxItems;
            }
            return resolved;
        };

        try {
            switch (name) {
                case 'validateTaxId':
                    if (typeof input.countryCode !== 'string' || typeof input.taxId !== 'string') {
                        return { error: 'INVALID_ARGUMENTS', message: 'countryCode and taxId must be strings.' } satisfies ToolExecutionError;
                    }
                    return await handlers.validateTaxId(input.countryCode, input.taxId, buildValidateOptions(false));

                case 'validateTaxIds': {
                    if (!Array.isArray(input.items)) {
                        return { error: 'INVALID_ARGUMENTS', message: 'items must be an array.' } satisfies ToolExecutionError;
                    }
                    if (typeof opts.maxItems === 'number' && Number.isFinite(opts.maxItems) && opts.maxItems >= 0 && input.items.length > opts.maxItems) {
                        return { error: 'TOOL_ERROR', message: `validateTaxIds: ${input.items.length} items exceeds maxItems (${opts.maxItems})` } satisfies ToolExecutionError;
                    }
                    const items: Array<{ countryCode: string; taxId: string }> = [];
                    for (const item of input.items) {
                        if (!isRecord(item) || typeof item.countryCode !== 'string' || typeof item.taxId !== 'string') {
                            return { error: 'INVALID_ARGUMENTS', message: 'Each item must have string countryCode and taxId.' } satisfies ToolExecutionError;
                        }
                        items.push({ countryCode: item.countryCode, taxId: item.taxId });
                    }
                    return await handlers.validateTaxIds(items, buildValidateOptions(true));
                }

                case 'getSupportedCountries':
                    return handlers.getSupportedCountries();

                case 'isCountrySupported':
                    if (typeof input.countryCode !== 'string') {
                        return { error: 'INVALID_ARGUMENTS', message: 'countryCode must be a string.' } satisfies ToolExecutionError;
                    }
                    return handlers.isCountrySupported(input.countryCode);

                case 'getTaxIdInfo':
                    if (typeof input.countryCode !== 'string') {
                        return { error: 'INVALID_ARGUMENTS', message: 'countryCode must be a string.' } satisfies ToolExecutionError;
                    }
                    return handlers.getTaxIdInfo(input.countryCode);

                case 'sanitize':
                    if (typeof input.input !== 'string') {
                        return { error: 'INVALID_ARGUMENTS', message: 'input must be a string.' } satisfies ToolExecutionError;
                    }
                    return handlers.sanitize(input.input);

                case 'maskTaxId': {
                    if (typeof input.taxId !== 'string') {
                        return { error: 'INVALID_ARGUMENTS', message: 'taxId must be a string.' } satisfies ToolExecutionError;
                    }
                    const visibleCount = typeof input.visibleCount === 'number' ? input.visibleCount : undefined;
                    const maskChar = typeof input.maskChar === 'string' ? input.maskChar : undefined;
                    return handlers.maskTaxId(input.taxId, visibleCount, maskChar);
                }

                default:
                    return { error: 'UNKNOWN_TOOL', message: `Unknown tool: ${String(name)}` } satisfies ToolExecutionError;
            }
        } catch (err) {
            const message = err instanceof Error ? err.message : 'Tool execution failed';
            return { error: 'TOOL_ERROR', message } satisfies ToolExecutionError;
        }
    };
}

export default taxIdTools;
