// Cloudflare Workers 진입점. 핵심 로직은 core/, D1 접근은 어댑터에만 둔다.
import { AimoaService } from './core/service.js';
import { D1Repo } from './adapters/d1/repo.js';
import { createWebCryptoPorts } from './adapters/webcrypto/ports.js';
import { createApp } from './http/router.js';

export default {
  async fetch(request, env) {
    if (!env.AIMOA_SERVER_SECRET) {
      return new Response(
        JSON.stringify({ error: 'config', message: 'AIMOA_SERVER_SECRET이 설정되지 않았습니다.' }),
        { status: 500, headers: { 'Content-Type': 'application/json' } },
      );
    }
    const service = new AimoaService({
      repo: new D1Repo(env.DB),
      ports: createWebCryptoPorts(),
      serverSecret: env.AIMOA_SERVER_SECRET,
      // 최초 1인 가입용. 가입 후 `wrangler secret delete AIMOA_BOOTSTRAP_TOKEN` 권장.
      bootstrapToken: env.AIMOA_BOOTSTRAP_TOKEN ?? null,
    });
    return createApp(service)(request);
  },
};
