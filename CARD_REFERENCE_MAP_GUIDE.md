# Card Reference Map Guide

这份文档说明三件事：

1. 如何根据文章 URL 里的后缀去 Supabase 反查对应卡密
2. 当前 `card_reference_map` 表的生成规则和查询 SQL
3. 新增 `cards` 数据时，为什么映射表会自动更新

## 1. 背景

现在项目已经把“卡密 -> 引用占位符”的映射改成了服务端查表模式。

核心表是：

- `public.cards`
- `public.card_reference_map`

其中：

- `cards` 是原始卡密表
- `card_reference_map` 是给每张卡预生成好的引用映射表

每一张卡会对应一组固定值：

- `ref_seg1`
- `ref_seg2`
- `ref_seg3`
- `ref_doi`
- `ref_vol`
- `ref_issue`
- `ref_pp_start`
- `ref_pp_end`

前端/文章里的 URL 后缀，本质上就是这些 `ref_seg*` 字段中的一部分或组合。

## 2. 表结构

定义在：

- [supabase-card-reference-map.sql](/Users/jielulululin/Desktop/jackalquant-deploy11/supabase-card-reference-map.sql:3)

关键字段：

```sql
card_id     bigint primary key
code        text
article_id  text
article_name text
ref_seg1    text
ref_seg2    text
ref_seg3    text
ref_doi     text
ref_vol     integer
ref_issue   integer
ref_pp_start integer
ref_pp_end   integer
seed        text
```

建议把这张表理解成“可反查的引用密码本”。

## 3. URL 后缀如何反查卡密

### 场景 A：URL 里有 3 段后缀

如果文章里的 URL 长这样：

```text
.../AB12/CD34/EF56
```

那通常对应：

- `AB12 -> ref_seg1`
- `CD34 -> ref_seg2`
- `EF56 -> ref_seg3`

可直接用：

```sql
select
  m.card_id,
  m.code,
  m.article_id,
  m.article_name,
  m.ref_seg1,
  m.ref_seg2,
  m.ref_seg3,
  m.ref_doi
from public.card_reference_map m
where m.ref_seg1 = 'AB12'
  and m.ref_seg2 = 'CD34'
  and m.ref_seg3 = 'EF56';
```

如果结果只返回一行，这张卡就是对应卡密。

### 场景 B：URL 里只有最后 1 段后缀

如果你只能拿到类似：

```text
.../EF56
```

那么只能先按 `ref_seg3` 查候选：

```sql
select
  m.card_id,
  m.code,
  m.article_id,
  m.article_name,
  m.ref_seg1,
  m.ref_seg2,
  m.ref_seg3
from public.card_reference_map m
where m.ref_seg3 = 'EF56'
order by m.article_id, m.code;
```

如果 URL 里还知道文章 ID，可以进一步缩小：

```sql
select
  m.card_id,
  m.code,
  m.article_id,
  m.article_name
from public.card_reference_map m
where m.article_id = 'ai_infra_2'
  and m.ref_seg3 = 'EF56';
```

### 场景 C：URL 后缀是三段拼起来的

如果页面上看到的是：

```text
AB12CD34EF56
```

可拆开后查询：

```sql
select
  m.card_id,
  m.code,
  m.article_id
from public.card_reference_map m
where m.ref_seg1 = substr('AB12CD34EF56', 1, 4)
  and m.ref_seg2 = substr('AB12CD34EF56', 5, 4)
  and m.ref_seg3 = substr('AB12CD34EF56', 9, 4);
```

### 场景 D：你拿到的是 DOI

如果文章里暴露出来的是 `ref_doi`，也可以直接反查：

```sql
select
  m.card_id,
  m.code,
  m.article_id,
  m.article_name,
  m.ref_doi
from public.card_reference_map m
where m.ref_doi = '202612345678';
```

## 4. 最常用的反查 SQL

### 按三段后缀精确反查

```sql
select m.*
from public.card_reference_map m
where m.ref_seg1 = 'AB12'
  and m.ref_seg2 = 'CD34'
  and m.ref_seg3 = 'EF56';
```

### 联表直接看原始卡表信息

```sql
select
  c.id,
  c.code,
  c.article_id,
  c.article_name,
  c.disabled,
  c.disabled_at,
  c.created_at,
  m.ref_seg1,
  m.ref_seg2,
  m.ref_seg3,
  m.ref_doi
from public.cards c
join public.card_reference_map m
  on m.card_id = c.id
where m.ref_seg1 = 'AB12'
  and m.ref_seg2 = 'CD34'
  and m.ref_seg3 = 'EF56';
```

### 查某篇文章下所有映射

```sql
select
  m.code,
  m.ref_seg1,
  m.ref_seg2,
  m.ref_seg3,
  m.ref_doi
from public.card_reference_map m
where m.article_id = 'ai_infra_2'
order by m.code;
```

### 查是否有碰撞

当前建了唯一索引，理论上不允许三段组合重复：

```sql
select
  ref_seg1,
  ref_seg2,
  ref_seg3,
  count(*)
from public.card_reference_map
group by ref_seg1, ref_seg2, ref_seg3
having count(*) > 1;
```

## 5. 这些后缀是怎么生成的

生成函数在：

- [supabase-card-reference-map.sql](/Users/jielulululin/Desktop/jackalquant-deploy11/supabase-card-reference-map.sql:33)

当前规则：

```sql
v_seed := md5(lower(coalesce(p_code, '')) || '|' || coalesce(p_article_id, '') || '|jackal-ref-v1');
```

然后从 `md5` 结果里切片：

- `ref_seg1 = upper(substr(v_seed, 1, 4))`
- `ref_seg2 = upper(substr(v_seed, 5, 4))`
- `ref_seg3 = upper(substr(v_seed, 9, 4))`

也就是说：

- 同一张卡在同一篇文章里，永远会得到同样的后缀
- 不同卡会得到不同后缀
- 因为拼入了 `article_id`，同一张卡如果文章不同，映射也会不同

## 6. 为什么新增卡密后会自动有映射

自动同步依赖 trigger。

定义在：

- [supabase-card-reference-map.sql](/Users/jielulululin/Desktop/jackalquant-deploy11/supabase-card-reference-map.sql:92)

触发器：

```sql
create trigger trg_sync_card_reference_map_from_cards
after insert or update of code, article_id, article_name on public.cards
for each row
execute function public.sync_card_reference_map_from_cards();
```

原理：

1. 只要 `cards` 有新纪录插入
2. 或者已有纪录的 `code/article_id/article_name` 被更新
3. trigger 就会调用 `sync_card_reference_map_from_cards()`
4. 再由它调用 `build_card_reference_fields()`
5. 最后把结果 `upsert` 到 `card_reference_map`

所以正常情况下你不需要手工维护映射表。

## 7. 新增卡密时实际发生了什么

假设你插入：

```sql
insert into public.cards (
  code,
  article_id,
  article_name,
  disabled
)
values (
  'KY-TEST-1234-ABCD',
  'ai_infra_2',
  '2026 AI 基建里的两个高弹性成长股',
  false
);
```

那么数据库会自动：

1. 写入 `cards`
2. 触发 `trg_sync_card_reference_map_from_cards`
3. 自动生成对应 `ref_seg1/2/3`、`ref_doi` 等字段
4. 写入 `card_reference_map`

验证是否成功：

```sql
select
  c.id,
  c.code,
  m.ref_seg1,
  m.ref_seg2,
  m.ref_seg3,
  m.ref_doi
from public.cards c
join public.card_reference_map m
  on m.card_id = c.id
where c.code = 'KY-TEST-1234-ABCD';
```

## 8. 如果历史数据没有映射怎么办

迁移 SQL 末尾已经包含一次全量回填：

- [supabase-card-reference-map.sql](/Users/jielulululin/Desktop/jackalquant-deploy11/supabase-card-reference-map.sql:155)

它会把现有所有 `cards` 批量导入 `card_reference_map`。

如果你想手工再补跑一次，可执行：

```sql
insert into public.card_reference_map (
  card_id,
  code,
  article_id,
  article_name,
  ref_seg1,
  ref_seg2,
  ref_seg3,
  ref_doi,
  ref_vol,
  ref_issue,
  ref_pp_start,
  ref_pp_end,
  seed
)
select
  c.id,
  c.code,
  c.article_id,
  c.article_name,
  ref.ref_seg1,
  ref.ref_seg2,
  ref.ref_seg3,
  ref.ref_doi,
  ref.ref_vol,
  ref.ref_issue,
  ref.ref_pp_start,
  ref.ref_pp_end,
  ref.seed
from public.cards c
cross join lateral public.build_card_reference_fields(c.code, c.article_id) ref
on conflict (card_id) do update
set
  code = excluded.code,
  article_id = excluded.article_id,
  article_name = excluded.article_name,
  ref_seg1 = excluded.ref_seg1,
  ref_seg2 = excluded.ref_seg2,
  ref_seg3 = excluded.ref_seg3,
  ref_doi = excluded.ref_doi,
  ref_vol = excluded.ref_vol,
  ref_issue = excluded.ref_issue,
  ref_pp_start = excluded.ref_pp_start,
  ref_pp_end = excluded.ref_pp_end,
  seed = excluded.seed,
  updated_at = now();
```

## 9. 运行时怎么使用这张表

> 注：旧版用 `get-article.js`，**该文件已删除**。现在由 `get-section.js` 负责。

服务端函数会优先查询 `card_reference_map`（`fetchCardReference`），查不到则用 `buildLegacyReferenceValues` 兜底：

- `netlify/functions/get-section.js` → `fetchCardReference()`

然后把返回的值通过 `resolveArticleTemplates()` 替换进文章模板。**注意：替换在三个流程里都做**——首次加载(init)、翻页(section)、断点续读(resume)：

- `netlify/functions/get-section.js` → `resolveArticleTemplates()`（init / section / resume 三处调用）

也就是说，最终链路是：

1. 用户输入卡密
2. 服务端验证卡密
3. 服务端从 `card_reference_map` 找到这张卡对应的 `ref_seg*` / `ref_doi`
4. 服务端把文章里的 `{{REF_SEG1}}` 等占位符替换掉
5. 前端收到的是已经替换完成的 HTML

## 10. 推荐的管理方式

日常排查时，最常用的是这三条：

### 通过 URL 三段后缀反查卡密

```sql
select code, article_id, article_name
from public.card_reference_map
where ref_seg1 = 'AB12'
  and ref_seg2 = 'CD34'
  and ref_seg3 = 'EF56';
```

### 通过 DOI 反查卡密

```sql
select code, article_id, article_name
from public.card_reference_map
where ref_doi = '202612345678';
```

### 看某张卡对应的全部引用映射

```sql
select *
from public.card_reference_map
where code = 'KY-TEST-1234-ABCD';
```

如果后面你希望更方便地查，我建议再补一个 RPC：

- 输入 `ref_seg1/ref_seg2/ref_seg3`
- 直接返回 `code/article_id/article_name`

这样后台和 SQL Editor 都更好用。
