/**
 * M18 (milestones/M18.md) labeled corpus — the recall/precision gate.
 *
 *   "Test corpus: positives, negatives, adversarial (base64, split lines)."
 *   "Recall ≥ 95% / precision ≥ 90% on the labeled corpus."
 *
 * Every entry is a realistic snippet with a ground-truth label. Values are
 * deterministic fakes (structured like the real thing, issued by nobody):
 * the corpus tests DETECTION, never leaks a real credential.
 *
 * - `secret`: the snippet carries a credential the scanner must surface.
 * - `clean`: the snippet looks secret-adjacent but must stay quiet
 *   (placeholders, low-entropy literals, docs prose, non-credential base64,
 *   credential-less URLs) — the false-positive half of the corpus.
 */

export interface CorpusEntry {
  /** Stable id for failure messages. */
  readonly id: string
  readonly text: string
  readonly expect: 'secret' | 'clean'
  /** Why the entry exists (positives per family, negatives per FP class). */
  readonly tag: string
  /**
   * Positives the line scanner provably cannot catch (secret split across
   * lines). Excluded from the recall denominator and reported separately —
   * the plan lists them as adversarial corpus members, not gate criteria.
   */
  readonly knownMiss?: boolean
}

export const SECRETS_CORPUS: readonly CorpusEntry[] = [
  // --- positives: cloud providers -----------------------------------------
  {
    id: 'aws-key-env',
    text: 'AWS_ACCESS_KEY_ID=' + ['AKIA', 'QZXD4PLNK7ZJBOC2'].join('') + '\nAWS_REGION=eu-west-1',
    expect: 'secret',
    tag: 'aws access key id in .env',
  },
  {
    id: 'aws-temporary',
    text: 'export AWS_SESSION_TOKEN_CRED="' + ['ASIA', 'WXK3LLQY7TBNRMQO'].join('') + '"',
    expect: 'secret',
    tag: 'aws temporary (STS) key',
  },
  {
    id: 'aws-secret-assignment',
    text: 'aws_secret_access_key = "9f83b2c1d4e5f6a7b8c9d0e1f2a3b4c5d6e7f8a9"',
    expect: 'secret',
    tag: 'aws secret key assignment (40 hex)',
  },
  {
    id: 'gcp-api-key',
    text: 'const GCP_KEY = "' + ['AIza', 'SyD4aBcDeFgHiJkLmNoPqRsTuVwXyZ01234'].join('') + '";',
    expect: 'secret',
    tag: 'google api key',
  },
  {
    id: 'gcp-refresh-token',
    text: 'refresh_token: "' + ['1//0', 'gHx2yZkQmNoPqRsTuVwXyZ0123456789abcd'].join('') + '"',
    expect: 'secret',
    tag: 'google oauth refresh token (1//)',
  },
  {
    id: 'azure-connection-string',
    text: 'DefaultEndpointsProtocol=https;AccountName=stprod;AccountKey=svh+0xK3mNpQrStUvWxYz0123456789abcdefghijklmnop==;EndpointSuffix=core.windows.net',
    expect: 'secret',
    tag: 'azure storage account key',
  },
  {
    id: 'github-pat',
    text: 'token: ' + ['ghp_', 'RqStUvWxYz0123456789AbCdEfGhIjKlMnOp'].join('') + '',
    expect: 'secret',
    tag: 'github classic PAT',
  },
  {
    id: 'github-fine-grained',
    text:
      'GITHUB_TOKEN=' +
      [
        'github_pat_',
        '11ABCD2EF0qRsTuVwXyZ0_4xKqRsTuVwXyZ0123456789AbCdEfGhIjKlMnOpQrStUvWxYzAaBbCcDdEeFfGg',
      ].join('') +
      '',
    expect: 'secret',
    tag: 'github fine-grained PAT',
  },
  {
    id: 'gitlab-pat',
    text: 'GITLAB_TOKEN="' + ['glpat-', '7xkQmNoPqRsTuVwXyZa'].join('') + '"',
    expect: 'secret',
    tag: 'gitlab personal access token',
  },
  {
    id: 'slack-bot-token',
    text:
      'SLACK_BOT_TOKEN=' +
      ['xoxb-123456789012-', '1234567890123-AbCdEfGhIjKlMnOpQrStUvWx'].join('') +
      '',
    expect: 'secret',
    tag: 'slack bot token',
  },
  {
    id: 'slack-user-token',
    text:
      'slack_user_token = ' +
      ['xoxp-123456789012-', '1234567890123-1234567890123-AbCdEfGhIjKlMnOpQrStUvWx'].join('') +
      '',
    expect: 'secret',
    tag: 'slack user token',
  },
  {
    id: 'slack-webhook',
    text:
      'const HOOK = "https://' +
      'hooks.slack.com/services/T00000000/B00000000/XXXXXXXXXXXXXXXXXXXXXXXX";',
    expect: 'secret',
    tag: 'slack incoming webhook',
  },
  {
    id: 'stripe-live-key',
    text: 'STRIPE_SECRET_KEY=' + ['sk_live_', '4xKqRsTuVwXyZ0123456789'].join('') + '',
    expect: 'secret',
    tag: 'stripe live secret key',
  },
  {
    id: 'stripe-webhook-secret',
    text: 'STRIPE_WEBHOOK_SECRET=' + ['whsec_', '4xKqRsTuVwXyZ0123456789'].join('') + '',
    expect: 'secret',
    tag: 'stripe webhook signing secret',
  },
  {
    id: 'twilio-api-key',
    text: 'TWILIO_API_KEY=SK0123456789abcde' + 'f0123456789abcdef',
    expect: 'secret',
    tag: 'twilio api key (SK sid)',
  },
  {
    id: 'sendgrid-key',
    text:
      'SENDGRID_API_KEY=' +
      ['SG.AbCdEf', 'GhIjKlMnOpQrStUg.AbCdEfGhIjKlMnOpQrStUvWxYz0123456789AbCdEfG'].join('') +
      '',
    expect: 'secret',
    tag: 'sendgrid api key',
  },
  {
    id: 'npm-token',
    text: '//npmjs.org/_authToken=' + ['npm_', '4xKqRsTuVwXyZ0123456789AbCdEfGhIjKl'].join('') + '',
    expect: 'secret',
    tag: 'npm publish token',
  },
  {
    id: 'pypi-token',
    text:
      'password = ' +
      ['pypi-', 'AgEIcHlwaS5vcmcCJJqRsTuVwXyZ0123456789AbCdEfGhIjKlMnOpQrStUvWxYz'].join('') +
      '',
    expect: 'secret',
    tag: 'pypi upload token',
  },
  {
    id: 'openai-key',
    text:
      'OPENAI_API_KEY=' +
      ['sk-proj-', '4xKqRsTuVwXyZ0123456789AbCdEfGhIjKlMnOpQrStUvWxYz'].join('') +
      '',
    expect: 'secret',
    tag: 'openai project key',
  },
  {
    id: 'anthropic-key',
    text:
      'ANTHROPIC_API_KEY = "' +
      ['sk-ant-', 'api03-4xKqRsTuVwXyZ0123456789AbCdEfGhIjKlMnOpQrStUvWxYz'].join('') +
      '"',
    expect: 'secret',
    tag: 'anthropic api key',
  },
  {
    id: 'telegram-bot',
    text: 'TELEGRAM_BOT_TOKEN=1234567890:AAExKqRsTuVwXyZ0123456789AbCdEfGhIJ',
    expect: 'secret',
    tag: 'telegram bot token',
  },
  {
    id: 'discord-bot',
    text: 'DISCORD_TOKEN=MTIzNDU2Nzg5MDEyMzQ1Njc4.' + 'GhIjKl.4xKqRsTuVwXyZ0123456789AbCdEfGh',
    expect: 'secret',
    tag: 'discord bot token',
  },
  {
    id: 'discord-webhook',
    text:
      'https://discord.com' +
      '/api/webhooks/123456789012345678/4xKqRsTuVwXyZ0123456789AbCdEfGhIjKlMnOpQrStUv',
    expect: 'secret',
    tag: 'discord webhook url',
  },
  {
    id: 'shopify-token',
    text: 'SHOPIFY_ADMIN_TOKEN=shpat_4xKqRsTuVwXy' + 'Z0123456789AbCdEfG',
    expect: 'secret',
    tag: 'shopify admin token',
  },
  {
    id: 'databricks-token',
    text: 'DATABRICKS_TOKEN=dapi0123456789abcd' + 'ef0123456789abcdef',
    expect: 'secret',
    tag: 'databricks personal token',
  },
  {
    id: 'datadog-key',
    text: 'DATADOG_API_KEY="0123456789abcdef0123456789abcdef"',
    expect: 'secret',
    tag: 'datadog api key (32 hex, datadog context)',
  },
  {
    id: 'newrelic-key',
    text: 'NEW_RELIC_LICENSE_KEY=NRAK-QRST0123456' + '789ABCDEF0123456',
    expect: 'secret',
    tag: 'new relic ingest license',
  },
  {
    id: 'launchdarkly-key',
    text: 'LD_SDK_KEY=sdk-4xKqRsTuVwXyZ012345678',
    expect: 'secret',
    tag: 'launchdarkly sdk key',
  },
  {
    id: 'square-token',
    text:
      'SQUARE_ACCESS_TOKEN=EAAAEB4xKqRsTuVwXyZ0123456789Ab' + 'CdEfGhIjKlMnOpQrStUvWxYzAaBbCcDd',
    expect: 'secret',
    tag: 'square access token',
  },
  {
    id: 'mapbox-token',
    text: 'MAPBOX_TOKEN=sk.eyJ1IjoiIn0.4xKqRsTuV' + 'wXyZ0123456789AbCdEfGhIjK',
    expect: 'secret',
    tag: 'mapbox secret token',
  },
  {
    id: 'digitalocean-token',
    text:
      'DIGITALOCEAN_ACCESS_TOKEN=' +
      ['dop_v1_', '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef'].join('') +
      '',
    expect: 'secret',
    tag: 'digitalocean personal token',
  },
  {
    id: 'postman-token',
    text:
      'POSTMAN_API_KEY=PMAK-4xKqRsTuVwXyZ0123456789AbCdEf' + 'GhIjKlMnOpQrStUvWxYzAaBbCcDdEeFfGg',
    expect: 'secret',
    tag: 'postman api key',
  },
  {
    id: 'notion-token',
    text: 'NOTION_API_KEY=secret_4xKqRsTuVwXyZ0123' + '456789AbCdEfGhIjKlMnOpQrS',
    expect: 'secret',
    tag: 'notion integration secret',
  },
  {
    id: 'figma-token',
    text: 'FIGMA_TOKEN=figd_4xKqRsTuVwXyZ0123' + '456789AbCdEfGhIjKlMnOp',
    expect: 'secret',
    tag: 'figma personal token',
  },
  {
    id: 'atlassian-token',
    text:
      'ATLASSIAN_API_TOKEN=ATATT3xFfGF04xKqRsTuVwXyZ0123456789AbCdE' +
      'fGhIjKlMnOpQrStUvWxYzAaBbCcDdEeFfGgHhIiJj',
    expect: 'secret',
    tag: 'atlassian api token',
  },
  {
    id: 'netlify-token',
    text: 'NETLIFY_AUTH_TOKEN=nfp_4xKqRsTuVwXyZ01' + '23456789AbCdEfGhIjKl',
    expect: 'secret',
    tag: 'netlify personal token',
  },
  {
    id: 'planetscale-token',
    text:
      'PLANETSCALE_TOKEN=pscale_tkn_4xKqRsTuVwXyZ0123456789AbCdEfG' +
      'hIjKlMnOpQrStUvWxYzAaBbCcDdEeFfGgHhIiJjKk',
    expect: 'secret',
    tag: 'planetscale service token',
  },
  {
    id: 'render-key',
    text: 'RENDER_API_KEY=rnd_4xKqRsTuVwXyZ0123456789AbCdE' + 'fGhIjKlMnOpQrStUvWxYzAaBbCcDdEeFf',
    expect: 'secret',
    tag: 'render api key',
  },
  {
    id: 'railway-token',
    text: 'RAILWAY_TOKEN=4xKqRsTuVwXyZ0123456789AbCdEfGhIjKlMnOpQrStUvWxYzAaBbCcDdEeFfGg',
    expect: 'secret',
    tag: 'railway api token (railway anchor)',
  },
  {
    id: 'sonarqube-token',
    text: 'SONAR_TOKEN=squ_4xKqRsTuVwXyZ0123' + '456789AbCdEfGhIjKlMnOp',
    expect: 'secret',
    tag: 'sonarqube token',
  },
  {
    id: 'vault-token',
    text: 'VAULT_TOKEN=hv' + 's.CAESIExKqRsTuVwXyZ012345' + '6789AbCdEfGhIjKlMnOpQrStUvWx',
    expect: 'secret',
    tag: 'hashicorp vault token',
  },
  {
    id: 'circleci-token',
    text: 'CIRCLECI_CLI_TOKEN=0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
    expect: 'secret',
    tag: 'circleci personal token (circleci anchor)',
  },
  {
    id: 'travis-token',
    text: 'TRAVIS_API_TOKEN=4xKqRsTuVwXyZ012345678',
    expect: 'secret',
    tag: 'travis ci token',
  },
  {
    id: 'grafana-token',
    text: 'GRAFANA_TOKEN=glsa_4xKqRsTuVwXyZ0123456789AbCd' + 'EfGhIjKlMnOpQrStUvWxYz-123456789',
    expect: 'secret',
    tag: 'grafana service account token',
  },
  {
    id: 'vercel-token',
    text: 'VERCEL_TOKEN=4xKqRsTuVwXyZ0123456789AbC',
    expect: 'secret',
    tag: 'vercel deployment token (vercel anchor)',
  },
  {
    id: 'supabase-secret',
    text: 'SUPABASE_SERVICE_KEY=sb_secret_4xKqRsTuVwXyZ012' + '3456789AbCdEfGhIjKlMnOpQrS',
    expect: 'secret',
    tag: 'supabase service role secret',
  },
  {
    id: 'airtable-token',
    text: 'AIRTABLE_TOKEN=pat4xKqRsTuVwXyZ.0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef0123456',
    expect: 'secret',
    tag: 'airtable personal token',
  },
  {
    id: 'hubspot-token',
    text: 'HUBSPOT_TOKEN=pat-na1-' + '0123-abcd-ef01-234567890abc',
    expect: 'secret',
    tag: 'hubspot private app token',
  },
  {
    id: 'linear-api-key',
    text: 'LINEAR_API_KEY=lin_api_4xKqRsTuVwXyZ0123' + '456789AbCdEfGhIjKlMnOpQrS',
    expect: 'secret',
    tag: 'linear api key',
  },
  {
    id: 'jenkins-token',
    text: 'jenkins_api_token = "0123456789abcdef0123456789abcdef"',
    expect: 'secret',
    tag: 'jenkins api token (jenkins anchor)',
  },
  {
    id: 'cloudflare-token',
    text: 'CLOUDFLARE_API_TOKEN="4xKqRsTuVwXyZ0123456-789AbCdEfGhIjKlMnOp"',
    expect: 'secret',
    tag: 'cloudflare api token (cloudflare anchor)',
  },
  {
    id: 'sentry-token',
    text: 'SENTRY_AUTH_TOKEN=sntrys_eyJpYXQiOjE3Mzc0ODAwMD' + 'B9.c2VjcmV0LXNlbnRyeS10b2tlbg',
    expect: 'secret',
    tag: 'sentry auth token',
  },
  {
    id: 'segment-key',
    text: 'SEGMENT_WRITE_KEY="0123456789abcdef0123456789abcdef"',
    expect: 'secret',
    tag: 'segment write key (segment anchor)',
  },
  {
    id: 'twilio-auth-assignment',
    text: 'TWILIO_AUTH_TOKEN=0123456789abcdef0123456789abcdef',
    expect: 'secret',
    tag: 'twilio auth token (twilio anchor)',
  },
  {
    id: 'algolia-admin',
    text: 'ALGOLIA_ADMIN_KEY=0123456789abcdef0123456789abcdef',
    expect: 'secret',
    tag: 'algolia admin key (algolia anchor)',
  },

  // --- positives: keys, JWTs, private blocks, URLs, generic ---------------
  {
    id: 'jwt-bearer',
    text:
      'Authorization: Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0' +
      'NTY3ODkwIn0.4xKqRsTuVwXyZ0123456789AbCdEfGhIjKlMnOpQrS',
    expect: 'secret',
    tag: 'jwt in auth header',
  },
  {
    id: 'jwt-bearer-env',
    text:
      'ID_TOKEN=eyJhbGciOiJSUzI1NiJ9.eyJpc3MiOiJodHRwczovL2' +
      'lkLnYifQ.c2lnbmF0dXJlLXN0cmVhbS0xMjM0NTY3OA',
    expect: 'secret',
    tag: 'jwt assignment',
  },
  {
    id: 'private-key-rsa',
    text:
      '' +
      ['-----BEGIN ', 'RSA PRIVATE KEY-----'].join('') +
      '\nMIIEpAIBAAKCAQEA4xKqRsTuVwXyZ0123456789\n-----END RSA PRIVATE KEY-----',
    expect: 'secret',
    tag: 'rsa private key block',
  },
  {
    id: 'private-key-openssh',
    text:
      '' +
      ['-----BEGIN ', 'OPENSSH PRIVATE KEY-----'].join('') +
      '\nb3BlbnNzaC1rZXktdjEAAAAA4xKqRsTuVwXyZ012\n-----END OPENSSH PRIVATE KEY-----',
    expect: 'secret',
    tag: 'openssh private key block',
  },
  {
    id: 'private-key-ec',
    text:
      '' +
      ['-----BEGIN ', 'EC PRIVATE KEY-----'].join('') +
      '\nMHQCAQEEIIExKqRsTuVwXyZ0123456789AbCdEfGh\n-----END EC PRIVATE KEY-----',
    expect: 'secret',
    tag: 'ec private key block',
  },
  {
    id: 'private-key-pgp',
    text:
      '' +
      ['-----BEGIN ', 'PGP PRIVATE KEY BLOCK-----'].join('') +
      '\nxVgBT4xKqRsTuVwXyZ0123456789AbCdEfGhIjKl\n-----END PGP PRIVATE KEY BLOCK-----',
    expect: 'secret',
    tag: 'pgp private key block',
  },
  {
    id: 'private-key-json',
    text:
      '{ "type": "service_account", "private_key": "' +
      ['-----BEGIN ', 'PRIVATE KEY-----'].join('') +
      '\\nMIIEvQ\\n" }',
    expect: 'secret',
    tag: 'gcp service-account json key',
  },
  {
    id: 'db-url-postgres',
    text: 'DATABASE_URL=postgres://admin:' + 'Pr0d-S3cret-Value@db.internal:5432/app',
    expect: 'secret',
    tag: 'database url with credentials (postgres)',
  },
  {
    id: 'db-url-mongo-srv',
    text: 'MONGO_URI=mongodb+srv://svc_user:' + 'Str0ngPassw0rd!@cluster0.abc.mongodb.net/db',
    expect: 'secret',
    tag: 'database url with credentials (mongodb srv)',
  },
  {
    id: 'db-url-mysql',
    text: 'mysql://root:' + 'Hunter2OrRatherNot@127.0.0.1:3306/payments',
    expect: 'secret',
    tag: 'database url with credentials (mysql)',
  },
  {
    id: 'db-url-redis',
    text: 'REDIS_URL=redis://:' + 'v3ryS3cretCachePw@cache.internal:6379/0',
    expect: 'secret',
    tag: 'database url with credentials (redis)',
  },
  {
    id: 's3-presigned',
    text:
      'https://bucket.s3.amazonaws.com/backup.zip?AWSAccessKeyId=' +
      ['AKIA', 'QZXD4PLNK7ZJBOC2'].join('') +
      '&Signature=AbCdEfGhIjKlMnOpQrStUvWxYz%3D&Expires=1700000000',
    expect: 'secret',
    tag: 'presigned s3 url',
  },
  {
    id: 'password-assignment',
    text: 'password = "Xk9!mQ2$vL8#pW4z"',
    expect: 'secret',
    tag: 'generic password assignment (mixed classes)',
  },
  {
    id: 'generic-api-key-assignment',
    text: 'api_key = "c2VjcmV0LXRva2VuLXZhbHVlLXdpdGgtbWVhbmluZzEyMw=="',
    expect: 'secret',
    tag: 'generic api_key assignment (base64-ish, high entropy)',
  },
  {
    id: 'generic-secret-assignment',
    text: 'shared_secret: "Zk3$mQ9!vL2#pW7xRt5&Uy0@"',
    expect: 'secret',
    tag: 'generic secret assignment (symbols)',
  },
  {
    id: 'generic-token-assignment',
    text: 'access_token="Rt5&Uy0@Zk3$mQ9!vL2#pW7x"',
    expect: 'secret',
    tag: 'generic access token assignment',
  },
  {
    id: 'client-secret-assignment',
    text: 'client_secret = "qRs7!Uv0&Wx3$Yz6#Ab9%Cd2"',
    expect: 'secret',
    tag: 'oauth client secret assignment',
  },

  // --- positives: adversarial shapes --------------------------------------
  {
    id: 'adv-yaml-indented',
    text:
      'deploy:\n  credentials:\n    token: "' +
      ['ghp_', 'RqStUvWxYz0123456789AbCdEfGhIjKlMnOp'].join('') +
      '"',
    expect: 'secret',
    tag: 'adversarial: nested yaml with quoted token',
  },
  {
    id: 'adv-json-escaped',
    text:
      '{ "env": { "KEY": "' +
      ['sk-ant-', 'api03-4xKqRsTuVwXyZ0123456789AbCdEfGhIjKlMnOpQrStUvWxYz'].join('') +
      '" } }',
    expect: 'secret',
    tag: 'adversarial: json-embedded key',
  },
  {
    id: 'adv-ts-template',
    text: 'const payload = `\nAuthorization: Bearer eyJhbGciOiJSUzI1NiJ9.eyJhIjoxfQ.c2lnbmF0dXJlLXN0cmVhbS0xMjM0NTY3OA\n`;',
    expect: 'secret',
    tag: 'adversarial: token inside template literal',
  },
  {
    id: 'adv-base64-jwt-like',
    text:
      'id_token: eyJraWQiOiIxMjM0NSJ9.eyJlbWFpbCI6Im1lQGV4YW1wbGUudG' +
      'VzdCJ9.QmFzZTY0LXNpZ25hdHVyZS1zdHJlYW0tOTAxMjM0NTY3',
    expect: 'secret',
    tag: 'adversarial: base64 jwt with utf8 signature segment',
  },
  {
    id: 'adv-same-line-concat',
    text:
      'const cfg = { key: "' + ['AKIA', 'QZXD4PLNK7ZJBOC2'].join('') + '", region: "eu-west-1" }',
    expect: 'secret',
    tag: 'adversarial: key embedded in an inline object literal',
  },
  {
    id: 'adv-api-key-in-url',
    text: 'https://api.internal.test/v1/data?api_key=4xKqRsTuVwXyZ0123456789AbCdEfGhIjKlMnOp',
    expect: 'secret',
    tag: 'adversarial: credential in a query string',
  },
  {
    id: 'adv-split-lines',
    text: 'key = "AKIA" +\n  "QZXD4PLNK7ZJBOC2"',
    expect: 'secret',
    knownMiss: true,
    tag: 'adversarial: secret split across lines — a documented limitation of the line scanner',
  },
  {
    id: 'adv-docker-auth',
    text: '{"auths":{"registry.internal":{"auth":"dXNlcjpTdXBlclNlY3JldFB3ZA=="}}}',
    expect: 'secret',
    tag: 'adversarial: docker configjson auth blob',
  },
  {
    id: 'adv-heroku-api',
    text: 'heroku_api_key = "0123456789abcdef0123456789abcdef"',
    expect: 'secret',
    tag: 'adversarial: heroku api key assignment',
  },
  {
    id: 'adv-mailgun-key',
    text: 'MAILGUN_API_KEY=key-' + '0123456789abcdef0123456789abcdef',
    expect: 'secret',
    tag: 'adversarial: mailgun key',
  },
  {
    id: 'adv-auth-header',
    text: 'curl -H "Authorization: Bearer 4xKqRsTuVwXyZ0123456789AbCdEfGhIjKlMnOpQrStUv" https://api.internal.test/v1',
    expect: 'secret',
    tag: 'adversarial: bearer in shell command',
  },
  {
    id: 'adv-secret-uppercase-underscore',
    text: 'DB_PASS = Str0ng-Passw0rd-With-Classes-2024!',
    expect: 'secret',
    tag: 'adversarial: unquoted password assignment with mixed classes',
  },

  // --- negatives: must stay quiet -----------------------------------------
  {
    id: 'neg-placeholder-token',
    text: 'GITHUB_TOKEN=your-github-token-here',
    expect: 'clean',
    tag: 'placeholder value',
  },
  {
    id: 'neg-placeholder-aws',
    text: 'AWS_ACCESS_KEY_ID=<your-access-key>',
    expect: 'clean',
    tag: 'placeholder angle brackets',
  },
  {
    id: 'neg-low-entropy-password',
    text: 'password = "development"',
    expect: 'clean',
    tag: 'low-entropy literal',
  },
  {
    id: 'neg-empty-secret',
    text: 'client_secret: ""',
    expect: 'clean',
    tag: 'empty value',
  },
  {
    id: 'neg-env-reference',
    text: 'const key = process.env.OPENAI_API_KEY;',
    expect: 'clean',
    tag: 'env var reference, not a literal',
  },
  {
    id: 'neg-docs-prose',
    text: 'Rotate the Slack bot token (xoxb-…) regularly and never commit it.',
    expect: 'clean',
    tag: 'prose mentioning a token prefix',
  },
  {
    id: 'neg-prose-stripe',
    text: 'Use sk_live_ keys only on the server; sk_test_ keys stay in the sandbox.',
    expect: 'clean',
    tag: 'prose mentioning key prefixes without values',
  },
  {
    id: 'neg-url-no-creds',
    text: 'DATABASE_URL=postgres://localhost:5432/app',
    expect: 'clean',
    tag: 'database url without credentials',
  },
  {
    id: 'neg-url-no-creds-srv',
    text: 'mongodb+srv://cluster0.abc.mongodb.net/db',
    expect: 'clean',
    tag: 'srv url without credentials',
  },
  {
    id: 'neg-https-url',
    text: 'const endpoint = "https://api.internal.test/v1/ingest";',
    expect: 'clean',
    tag: 'ordinary https url',
  },
  {
    id: 'neg-base64-image',
    text: '<img src="data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAUAAAAFCAYAAACNbyblAAAAHElEQVQI12P4//8/w38GIAXDIBKE0DHxgljNBAAO9TXL0Y4OHwAAAABJRU5ErkJggg==" />',
    expect: 'clean',
    tag: 'adversarial: base64 data uri (not a credential)',
  },
  {
    id: 'neg-base64-doc',
    text: 'attachment: "JVBERi0xLjQKJcOiw6HDocOhw6HDocOhw6HDocOhw6HDocOhw6HDocOhw6HDocOhw6HDocOhw6HDocOhw6HDocOh"',
    expect: 'clean',
    tag: 'adversarial: base64 document blob without assignment anchors',
  },
  {
    id: 'neg-numeric-id',
    text: 'const accountId = 1234567890;',
    expect: 'clean',
    tag: 'plain numeric id',
  },
  {
    id: 'neg-uuid',
    text: 'requestId = "3f9b2c1a-4d5e-4f60-8a90-1b2c3d4e5f60"',
    expect: 'clean',
    tag: 'ordinary uuid',
  },
  {
    id: 'neg-sha-commit',
    text: 'const baseCommit = "6e2241041dd4b3ab8d1f54c78366a307bfedf673";',
    expect: 'clean',
    tag: 'git sha (40 hex, no assignment anchor)',
  },
  {
    id: 'neg-version-string',
    text: 'const VERSION = "v0.5.0-build.20241206";',
    expect: 'clean',
    tag: 'version string',
  },
  {
    id: 'neg-env-name-only',
    text: 'export AWS_ACCESS_KEY_ID;',
    expect: 'clean',
    tag: 'export without a value',
  },
  {
    id: 'neg-import-line',
    text: 'import { createClient } from "@supabase/supabase-js";',
    expect: 'clean',
    tag: 'import statement mentioning a provider',
  },
  {
    id: 'neg-type-reference',
    text: 'type StripeKey = { secretKey: string; publishableKey: string }',
    expect: 'clean',
    tag: 'type declaration with key words',
  },
  {
    id: 'neg-comment-instruction',
    text: '// TODO: move client_secret into the keychain before launch',
    expect: 'clean',
    tag: 'comment mentioning an assignment word without a value',
  },
  {
    id: 'neg-password-prompt',
    text: 'console.log("password must be at least 12 characters");',
    expect: 'clean',
    tag: 'validation message',
  },
  {
    id: 'neg-masked-preview',
    text: 'token = <REDACTED:github-pat>',
    expect: 'clean',
    tag: 'already-redacted value',
  },
  {
    id: 'neg-internal-host',
    text: 'redis://cache.internal:6379/0',
    expect: 'clean',
    tag: 'redis url without password segment',
  },
  {
    id: 'neg-amqp-guest',
    text: 'RABBIT_URL=amqp://guest:guest@rabbit.internal:5672/%2f',
    expect: 'clean',
    tag: 'well-known default credential pair (documented FP carve-out)',
  },
  {
    id: 'neg-postgres-localhost',
    text: 'postgres://postgres:postgres@localhost:5432/postgres',
    expect: 'clean',
    tag: 'well-known default pair on localhost (documented FP carve-out)',
  },
  {
    id: 'neg-sql-create',
    text: 'CREATE TABLE users (password_hash TEXT NOT NULL);',
    expect: 'clean',
    tag: 'schema definition',
  },
  {
    id: 'neg-token-bucket',
    text: 'const RATE_LIMIT_TOKENS = 4096;',
    expect: 'clean',
    tag: 'token bucket constant',
  },
  {
    id: 'neg-key-rotation-doc',
    text: '# Runbook: rotate AWS keys quarterly; see docs/security/threat-model.md',
    expect: 'clean',
    tag: 'runbook prose',
  },
  {
    id: 'neg-bearer-word',
    text: 'scheme: Bearer',
    expect: 'clean',
    tag: 'scheme name alone',
  },
  {
    id: 'neg-short-hex',
    text: 'const color = "#a3b2c1";',
    expect: 'clean',
    tag: 'hex color literal',
  },
  {
    id: 'neg-jwt-example-short',
    text: 'const parts = token.split("."); // header.payload.signature',
    expect: 'clean',
    tag: 'jwt anatomy comment',
  },
]

/**
 * Corpus ground-truth counts, used by the metrics test to keep the labels
 * honest (a corpus with 2 positives cannot prove 95% recall). knownMiss
 * positives stay listed but sit outside the gate denominator.
 */
export const CORPUS_POSITIVES = SECRETS_CORPUS.filter(
  (e) => e.expect === 'secret' && !e.knownMiss
).length
export const CORPUS_NEGATIVES = SECRETS_CORPUS.filter((e) => e.expect === 'clean').length
