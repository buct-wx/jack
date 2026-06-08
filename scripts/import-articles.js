const fs = require('fs');
const path = require('path');
const { createClient } = require('@supabase/supabase-js');

const projectRoot = path.resolve(__dirname, '..');
const defaultEnvPath = path.join(projectRoot, '.env.local');

function loadEnvFile(filePath) {
  if (!fs.existsSync(filePath)) return;

  const lines = fs.readFileSync(filePath, 'utf8').split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eqIndex = trimmed.indexOf('=');
    if (eqIndex === -1) continue;
    const key = trimmed.slice(0, eqIndex).trim();
    const value = trimmed.slice(eqIndex + 1).trim();
    if (!process.env[key]) {
      process.env[key] = value;
    }
  }
}

loadEnvFile(defaultEnvPath);

const SUPABASE_URL = process.env.SUPABASE_URL || '';
const SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || '';
const EXPORT_JSON_PATH = process.env.EXPORT_JSON_PATH || './articles-export.json';

if (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY) {
  console.error('Missing SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY. Fill .env.local first.');
  process.exit(1);
}

const jsonPath = path.resolve(projectRoot, EXPORT_JSON_PATH);
if (!fs.existsSync(jsonPath)) {
  console.error(`Export JSON not found: ${jsonPath}`);
  process.exit(1);
}

const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, {
  auth: { persistSession: false, autoRefreshToken: false },
});

async function main() {
  const raw = fs.readFileSync(jsonPath, 'utf8');
  const records = JSON.parse(raw);

  if (!Array.isArray(records) || records.length === 0) {
    throw new Error('Export JSON is empty or invalid');
  }

  const payload = records.map((row) => ({
    id: row.id,
    name: row.name,
    content_html: row.content_html,
    excerpt: row.excerpt || '',
    cover_url: row.cover_url || '',
    is_published: row.is_published !== false,
    updated_at: new Date().toISOString(),
  }));

  const { error, data } = await supabase
    .from('articles')
    .upsert(payload, { onConflict: 'id' })
    .select('id, name');

  if (error) {
    throw error;
  }

  console.log('Imported articles:');
  for (const row of data || []) {
    console.log(`- ${row.id}: ${row.name}`);
  }
}

main().catch((error) => {
  console.error(error.message || error);
  process.exit(1);
});
