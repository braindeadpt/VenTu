export type JsonRpcId = string | number | null;

export const JSON_RPC_PARSE_ERROR = -32700;
export const JSON_RPC_INVALID_REQUEST = -32600;
export const JSON_RPC_METHOD_NOT_FOUND = -32601;
export const JSON_RPC_INVALID_PARAMS = -32602;
export const JSON_RPC_INTERNAL_ERROR = -32603;

export interface JsonRpcRequestMessage {
  kind: 'request';
  id: JsonRpcId;
  method: string;
  params?: unknown;
  raw: Record<string, unknown>;
}

export interface JsonRpcNotificationMessage {
  kind: 'notification';
  method: string;
  params?: unknown;
  raw: Record<string, unknown>;
}

export interface JsonRpcInvalidMessage {
  kind: 'invalid';
  id: JsonRpcId;
  reason: string;
}

export type JsonRpcMessage =
  | JsonRpcRequestMessage
  | JsonRpcNotificationMessage
  | JsonRpcInvalidMessage;

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function validId(value: unknown): value is JsonRpcId {
  return (
    value === null ||
    typeof value === 'string' ||
    (typeof value === 'number' && Number.isFinite(value) && Number.isInteger(value))
  );
}

/** Parses and validates one JSON-RPC 2.0 message object (not batch arrays). */
export function parseJsonRpcMessage(value: unknown): JsonRpcMessage {
  if (!isPlainObject(value)) {
    return { kind: 'invalid', id: null, reason: 'message is not an object' };
  }

  const hasId = Object.prototype.hasOwnProperty.call(value, 'id');
  const id = hasId && validId(value.id) ? value.id : null;

  if (value.jsonrpc !== '2.0') {
    return { kind: 'invalid', id, reason: 'jsonrpc must be "2.0"' };
  }
  if (typeof value.method !== 'string' || value.method.length === 0) {
    return { kind: 'invalid', id, reason: 'method must be a non-empty string' };
  }
  if (hasId && !validId(value.id)) {
    return { kind: 'invalid', id: null, reason: 'id must be a string, integer or null' };
  }

  const base = {
    method: value.method,
    ...(Object.prototype.hasOwnProperty.call(value, 'params') ? { params: value.params } : {}),
    raw: value,
  };

  if (!hasId) {
    return { kind: 'notification', ...base };
  }
  return { kind: 'request', id, ...base };
}

export function jsonRpcResult(id: JsonRpcId, result: unknown): Record<string, unknown> {
  return { jsonrpc: '2.0', id, result };
}

export function jsonRpcError(
  id: JsonRpcId,
  code: number,
  message: string,
  data?: unknown,
): Record<string, unknown> {
  return {
    jsonrpc: '2.0',
    id,
    error: {
      code,
      message,
      ...(data === undefined ? {} : { data }),
    },
  };
}
