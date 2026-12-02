/* The apps a throwaway core finds on its PATH: a `claude` and a `copilot` that do nothing, so no real app is ever asked,
   except that `claude` answers Dump mode's split by handing the dump to the scripted splitter through the real MCP tools
   (as tests/ui/dump-live.test.mjs does). Pair it with roles.split = claude-code in the store's config. */
import { writeFileSync, chmodSync } from 'node:fs';
import { join } from 'node:path';

export const SPLIT_ROLE = { split: { client: 'claude-code' } };

export function stubApps(bin, root) {
  writeFileSync(join(bin, 'copilot'), '#!/bin/sh\nexit 1\n');
  writeFileSync(join(bin, 'split_stub.py'), ['import os, sys', 'from fuzz.db import Core', 'from fuzz.roles import scripted',
    'scripted.run_split(Core(os.environ["FUZZ_HOME"], int(os.environ.get("FUZZ_USER", "1"))), (sys.argv[1], ""))'].join('\n'));
  writeFileSync(join(bin, 'claude'), ['#!/bin/bash',
    'id=$(printf "%s" "$2" | sed -n \'s/.*dump_id: \\([0-9][0-9]*\\).*/\\1/p\' | head -1)',
    '[ -z "$id" ] && exit 1',
    `(cd "${join(root, 'core')}" && uv run python "${join(bin, 'split_stub.py')}" "$id" >&2)`,
    'echo \'{"type":"result","subtype":"success","is_error":false,"duration_ms":1000,"result":"ok","usage":{"input_tokens":1,"output_tokens":1}}\''].join('\n'));
  for (const n of ['claude', 'copilot']) chmodSync(join(bin, n), 0o755);
}
