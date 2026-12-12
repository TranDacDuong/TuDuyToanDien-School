const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const { PGlite } = require("@electric-sql/pglite");

test("admin preview returns only recent authorized parent conversations", async () => {
  const db = new PGlite();
  try {
    await db.exec(`
      CREATE ROLE anon;
      CREATE ROLE authenticated;
      CREATE FUNCTION public.is_admin_actor() RETURNS boolean LANGUAGE sql AS $$
        SELECT current_setting('test.admin', true) = 'yes'
      $$;
      CREATE TABLE public.users (id uuid PRIMARY KEY, full_name text, email text, avatar_url text, role text);
      CREATE TABLE public.parent_students (parent_id uuid, student_id uuid, revoked_at timestamptz);
      CREATE TABLE public.conversations (id uuid PRIMARY KEY, kind text, direct_key text);
      CREATE TABLE public.messages (id uuid PRIMARY KEY, conversation_id uuid, created_at timestamptz, content text);
      INSERT INTO users (id, role) VALUES ('01000000-0000-0000-0000-000000000001', 'student');
      INSERT INTO users (id, full_name, role)
        SELECT ('10000000-0000-0000-0000-' || lpad(n::text, 12, '0'))::uuid, 'Parent ' || n, 'parent'
        FROM generate_series(1, 35) n;
      INSERT INTO parent_students
        SELECT id, '01000000-0000-0000-0000-000000000001', CASE WHEN full_name = 'Parent 35' THEN now() END
        FROM users WHERE role = 'parent';
      INSERT INTO conversations
        SELECT id, 'direct', '00000000-0000-0000-0000-000000000001_' || id::text
        FROM users WHERE role = 'parent';
      INSERT INTO messages
        SELECT id, id, '2026-01-01'::timestamptz + (right(id::text, 2)::integer * interval '1 minute'), 'Preview'
        FROM conversations;
      INSERT INTO messages VALUES (
        '90000000-0000-0000-0000-000000000034', '10000000-0000-0000-0000-000000000034',
        '2026-01-02'::timestamptz, 'Latest'
      );
    `);
    await db.exec(fs.readFileSync("SQL fast admin inbox.sql", "utf8"));
    await db.exec("SET ROLE anon");
    await assert.rejects(db.query("SELECT * FROM public.list_mindup_admin_inbox_preview()"), /permission denied/i);
    await db.exec("SET ROLE authenticated");
    await assert.rejects(db.query("SELECT * FROM public.list_mindup_admin_inbox_preview()"), /Access denied/);
    await db.exec("SET test.admin = 'yes'");
    const { rows } = await db.query("SELECT * FROM public.list_mindup_admin_inbox_preview()");
    assert.equal(rows.length, 30);
    assert.equal(rows[0].parent_name, "Parent 34");
    assert.equal(rows[0].last_content, "Latest");
    assert.ok(!rows.some(row => row.parent_name === "Parent 35"));
    assert.equal(new Set(rows.map(row => row.conversation_id)).size, 30);
  } finally {
    await db.close();
  }
});
