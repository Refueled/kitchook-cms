import { createServer as createHttpServer, type Server } from 'node:http';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveContentPaths, type ResolveOptions } from '../core/content-dir.ts';
import { buildSecurityPolicy, evaluateRequest, isMutating } from './security.ts';
import { handleRequest, mapError } from './routes.ts';
import { resolveStaticAssets } from './static.ts';
import { sendError } from './http.ts';
import { handleScan } from './scan.ts';

/** Loopback only: this server can rewrite the user's recipe files. */
export const DEFAULT_HOST = '127.0.0.1';
export const DEFAULT_PORT = 5178;

const PACKAGE_ROOT = fileURLToPath(new URL('../../', import.meta.url));

export interface ServeOptions extends ResolveOptions {
  host?: string;
  port?: number;
  /** Extra origins permitted to issue mutating requests, e.g. a Vite dev server. */
  allowedOrigins?: string[];
  /** Extra candidate directories for the built interface. */
  staticRoots?: string[];
}

export interface RunningServer {
  origin: string;
  host: string;
  port: number;
  contentDir: string;
  /** Whether a built interface was found and is being served. */
  interfaceBuilt: boolean;
  close(): Promise<void>;
}

function listen(server: Server, port: number, host: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const onError = (error: Error): void => reject(error);
    server.once('error', onError);
    server.listen(port, host, () => {
      server.off('error', onError);
      resolve();
    });
  });
}

/**
 * Start the local content API.
 *
 * The security policy is built after `listen` because it needs the resolved
 * port for the exact `Host` values; a request that arrives before that is
 * rejected, which cannot happen in practice since the socket is not accepting
 * until listen completes.
 */
export async function startServer(options: ServeOptions = {}): Promise<RunningServer> {
  const paths = await resolveContentPaths(options);
  const host = options.host ?? DEFAULT_HOST;
  const requestedPort = options.port ?? DEFAULT_PORT;

  const assets = await resolveStaticAssets([
    join(PACKAGE_ROOT, 'web', 'dist'),
    ...(options.staticRoots ?? []),
  ]);

  const context = { paths, assets };

  let policy = buildSecurityPolicy({ hosts: [host], origins: [] });

  // Atomic rename protects readers, but two tabs could both check the same
  // ETag before either rename. Serialize mutations for this local cookbook,
  // including directory moves. Reads never wait for the queue.
  let writes = Promise.resolve();
  const server = createHttpServer((req, res) => {
    void (async () => {
      try {
        const failure = evaluateRequest(req, policy);
        if (failure !== null) {
          sendError(res, failure.status, failure.code, failure.message);
          return;
        }
        // Vision requests can take minutes and don't write cookbook data.
        // The separate reviewed-draft route still joins the write queue.
        if (req.url === '/api/ingest' && (req.method === 'POST' || req.method === 'GET')) {
          await handleScan(req, res);
          return;
        }
        if (!isMutating(req.method)) {
          await handleRequest(req, res, context);
          return;
        }
        const write = writes.then(() => handleRequest(req, res, context));
        // Report failures to their own request without poisoning later writes.
        writes = write.catch(() => {});
        await write;
      } catch (error) {
        const mapped = mapError(error);
        if (res.headersSent) res.end();
        else sendError(res, mapped.status, mapped.code, mapped.message);
      }
    })();
  });

  await listen(server, requestedPort, host);

  const address = server.address();
  const port = typeof address === 'object' && address !== null ? address.port : requestedPort;

  const loopbackNames = ['127.0.0.1', 'localhost', '[::1]'];
  const hosts = new Set<string>([`${host}:${port}`]);
  const origins = new Set<string>();

  for (const name of loopbackNames) {
    hosts.add(`${name}:${port}`);
    origins.add(`http://${name}:${port}`);
  }

  for (const extra of options.allowedOrigins ?? []) {
    let url: URL;
    try {
      url = new URL(extra);
    } catch {
      server.close();
      throw new Error(`allowedOrigins entry is not a valid absolute URL: ${extra}`);
    }
    origins.add(url.origin);
  }

  policy = buildSecurityPolicy({ hosts: [...hosts], origins: [...origins] });

  return {
    origin: `http://${host}:${port}`,
    host,
    port,
    contentDir: paths.root,
    interfaceBuilt: assets !== null,
    async close() {
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      });
    },
  };
}
