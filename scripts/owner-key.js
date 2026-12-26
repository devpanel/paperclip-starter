'use strict';
// A key of the owner for Paperclip's API, made for the length of one piece of work. Of Paperclip's tables only that of
// these keys is written.
module.exports = (sql, name) => ({
  addKey: (userId, hash) => sql`insert into board_api_keys (user_id, name, key_hash, expires_at)
    values (${userId}, ${name}, ${hash}, now() + interval '10 minutes')`,
  // By name, so that the key of a run that was killed goes too.
  removeKeys: () => sql`delete from board_api_keys where name = ${name}`,
});
