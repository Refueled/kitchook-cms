import type { IncomingMessage } from 'node:http';

/**
 * A local server that can rewrite recipe files is reachable by any page the
 * browser loads, so it needs its own defences rather than relying on being
 * "localhost only".
 */
export interface SecurityPolicy {
  /** Exact `Host` values accepted, including the port. */
  allowedHosts: Set<string>;
  /** Origins permitted to issue mutating requests. */
  allowedOrigins: Set<string>;
  /** Header that proves the request came from the manager's own interface. */
  requiredHeaderName: string;
  requiredHeaderValue: string;
}

export interface SecurityFailure {
  status: number;
  code: string;
  message: string;
}

function readHeader(req: IncomingMessage, name: string): string | undefined {
  const value = req.headers[name];
  return Array.isArray(value) ? value[0] : value;
}

export function isMutating(method: string | undefined): boolean {
  return method !== undefined && method !== 'GET' && method !== 'HEAD' && method !== 'OPTIONS';
}

/**
 * Reject requests that did not come from the manager's own interface.
 *
 * - `Host` must be a known local name. Without this, a hostile domain that
 *   resolves to `127.0.0.1` (DNS rebinding) would be treated as same-origin and
 *   could read the whole collection.
 * - Mutating requests must carry the manager's custom header. A cross-site
 *   form post cannot set custom headers, so this alone blocks the classic
 *   form-based write.
 * - An `Origin` that is present must be explicitly allowed, which keeps a
 *   separate development frontend working without opening the server to
 *   arbitrary pages.
 */
export function evaluateRequest(
  req: IncomingMessage,
  policy: SecurityPolicy,
): SecurityFailure | null {
  const host = readHeader(req, 'host');
  if (host === undefined || !policy.allowedHosts.has(host.toLowerCase())) {
    return {
      status: 403,
      code: 'HOST_NOT_ALLOWED',
      message: `Requests must address the content manager as ${[...policy.allowedHosts].join(' or ')}.`,
    };
  }

  if (!isMutating(req.method)) return null;

  const origin = readHeader(req, 'origin');
  if (origin !== undefined && origin !== '' && !policy.allowedOrigins.has(origin)) {
    return {
      status: 403,
      code: 'ORIGIN_NOT_ALLOWED',
      message: `Origin ${origin} is not allowed to modify content.`,
    };
  }

  const provided = readHeader(req, policy.requiredHeaderName);
  if (provided !== policy.requiredHeaderValue) {
    return {
      status: 403,
      code: 'MISSING_REQUEST_HEADER',
      message: `Mutating requests must include ${policy.requiredHeaderName}: ${policy.requiredHeaderValue}.`,
    };
  }

  return null;
}

export function buildSecurityPolicy(options: {
  hosts: string[];
  origins: string[];
  requiredHeaderName?: string;
  requiredHeaderValue?: string;
}): SecurityPolicy {
  return {
    allowedHosts: new Set(options.hosts.map((host) => host.toLowerCase())),
    allowedOrigins: new Set(options.origins),
    requiredHeaderName: options.requiredHeaderName ?? 'x-kitchook-cms',
    requiredHeaderValue: options.requiredHeaderValue ?? '1',
  };
}
