'use strict';
// Stores the owner invitation that whoever created this app already holds. Only the SHA-256 of its token comes in,
// so nothing in the app can be used to open it. Does nothing when Paperclip has an owner or knows the invitation.
const postgres = require('postgres');

const hash = process.env.PAPERCLIP_OWNER_TOKEN_SHA256 || '';

async function main() {
  if (!/^[0-9a-f]{64}$/.test(hash)) throw new Error('PAPERCLIP_OWNER_TOKEN_SHA256 is not a SHA-256 in lower-case hex');
  const sql = postgres(process.env.DATABASE_URL, { max: 1, connect_timeout: 10 });
  try {
    const added = await sql`
      insert into invites (invite_type, token_hash, allowed_join_types, expires_at, invited_by_user_id)
      select 'bootstrap_ceo', ${hash}, 'human', now() + interval '30 days', 'system'
      where not exists (select 1 from instance_user_roles where role = 'instance_admin')
      on conflict (token_hash) do nothing
      returning id`;
    console.log(`[starter] owner invitation ${added.length ? 'stored' : 'not needed'}`);
  } finally {
    await sql.end({ timeout: 5 });
  }
}

main().catch((error) => {
  console.error(`[starter] could not store the owner invitation: ${error.message}`);
  process.exitCode = 1;
});
