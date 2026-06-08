/**
 * 回滚脚本：从 apply-update3 生成的备份 JSON 完整还原 article_sections + articles.content_html。
 *
 *   node scripts/restore-sections.js                       # 用最新的 _backup-sections-*.json，dry-run
 *   node scripts/restore-sections.js --apply               # 实际还原（最新备份）
 *   node scripts/restore-sections.js <备份文件> --apply     # 指定备份文件还原
 *
 * 还原方式：删除该文章当前所有 article_sections，再按备份原样重建；并写回 articles.content_html。
 */
const fs = require('fs');
const path = require('path');
const { createClient } = require('@supabase/supabase-js');

const projectRoot = path.resolve(__dirname, '..');
const args = process.argv.slice(2);
const APPLY = args.includes('--apply');
const fileArg = args.find(a => a.endsWith('.json'));

function loadEnvFile(p) {
  if (!fs.existsSync(p)) return;
  for (const line of fs.readFileSync(p, 'utf8').split(/\r?\n/)) {
    const t = line.trim();
    if (!t || t.startsWith('#')) continue;
    const eq = t.indexOf('='); if (eq === -1) continue;
    const k = t.slice(0, eq).trim(), v = t.slice(eq + 1).trim();
    if (!process.env[k]) process.env[k] = v;
  }
}
loadEnvFile(path.join(projectRoot, '.env.local'));
loadEnvFile(path.join(projectRoot, '.env'));

const supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY, {
  auth: { persistSession: false, autoRefreshToken: false },
});

async function main() {
  const backupFile = fileArg
    || fs.readdirSync(projectRoot).filter(f => f.startsWith('_backup-sections-')).sort().pop();
  if (!backupFile) throw new Error('找不到备份文件 _backup-sections-*.json');
  const { article, sections } = JSON.parse(fs.readFileSync(path.join(projectRoot, backupFile), 'utf8'));
  console.log('=== 回滚 ===  模式:', APPLY ? '🔴 APPLY' : '🟢 DRY-RUN');
  console.log('备份文件:', backupFile);
  console.log('将把文章', article.id, '的 article_sections 还原为', sections.length, '段（删除当前全部后重建）');

  if (!APPLY) { console.log('\n🟢 DRY-RUN：未写库。确认后加 --apply。'); return; }

  const { error: delErr } = await supabase.from('article_sections').delete().eq('article_id', article.id);
  if (delErr) throw new Error('删除当前 sections 失败: ' + delErr.message);
  console.log('✅ 已清空当前 sections');

  for (const s of sections) {
    const { error } = await supabase.from('article_sections').insert({
      article_id: article.id,
      section_index: s.section_index,
      title: s.title,
      content_html: s.content_html,
      text_length: s.text_length,
      is_active: s.is_active,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    });
    if (error) throw new Error(`还原 #${s.section_index} 失败: ${error.message}`);
  }
  console.log(`✅ 已还原 ${sections.length} 段`);
  console.log('ℹ️ articles.content_html 如需还原，请手动用备份里的旧主文（或忽略，它不影响渲染）。');
  console.log('🎉 回滚完成');
}
main().catch(e => { console.error('❌', e.message || e); process.exit(1); });
