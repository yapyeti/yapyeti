// Only the tables and columns of Chatwoot that the import touches.
export const CHATWOOT_TABLES = `
  CREATE TABLE access_tokens (owner_type text, owner_id bigint, token text);
  CREATE TABLE account_users (user_id bigint, account_id bigint);
  CREATE TABLE agent_bots (id bigint, account_id bigint);
  CREATE TABLE labels (id serial, title text, color text, show_on_sidebar boolean, account_id int, created_at timestamp, updated_at timestamp);
  CREATE TABLE contacts (id serial, name text, phone_number text, account_id int, identifier text, created_at timestamp, updated_at timestamp, UNIQUE (identifier, account_id));
  CREATE TABLE tags (id serial, name text UNIQUE, taggings_count int);
  CREATE TABLE taggings (id serial, tag_id int, taggable_type text, taggable_id int, context text, created_at timestamp);
  CREATE TABLE messages (id serial, account_id int, source_id text, status int, created_at timestamp, updated_at timestamp, content text, processed_message_content text, inbox_id int, conversation_id int, message_type int, private boolean, content_type int, sender_type text, sender_id int);
  CREATE TABLE inboxes (id int, account_id int);
  CREATE TABLE contact_inboxes (id serial, contact_id int, inbox_id int, source_id text, created_at timestamp, updated_at timestamp);
  CREATE TABLE conversations (id serial, account_id int, inbox_id int, status int, contact_id int, contact_inbox_id int, uuid uuid, last_activity_at timestamp, created_at timestamp, updated_at timestamp);
`;
