const fs = require('fs');
const path = require('path');

const projectRoot = path.resolve(__dirname, '..');
const htmlPath = path.join(projectRoot, 'jackalquant-deploy', 'index.html');
const outputPath = path.join(projectRoot, 'articles-export.json');

function extractArticlesObject(html) {
  const match = html.match(/const ARTICLES = \{([\s\S]*?)\n\};/);
  if (!match) {
    throw new Error('Could not locate const ARTICLES block in index.html');
  }
  return match[1];
}

function parseArticlesMeta(block) {
  const result = [];
  const articleRegex = /(\w+)\s*:\s*\{([\s\S]*?)\}/g;
  let articleMatch;

  while ((articleMatch = articleRegex.exec(block)) !== null) {
    const articleId = articleMatch[1];
    const body = articleMatch[2];
    const nameMatch = body.match(/name\s*:\s*'([^']+)'/);
    const templateMatch = body.match(/template\s*:\s*'([^']+)'/);

    if (!nameMatch || !templateMatch) {
      continue;
    }

    result.push({
      id: articleId,
      name: nameMatch[1],
      templateId: templateMatch[1],
    });
  }

  return result;
}

function extractTemplateInnerHtml(html, templateId) {
  const escapedId = templateId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const regex = new RegExp(`<template\\s+id=["']${escapedId}["']>([\\s\\S]*?)<\\/template>`);
  const match = html.match(regex);

  if (!match) {
    throw new Error(`Could not locate template with id: ${templateId}`);
  }

  return match[1].trim();
}

function buildExcerpt(contentHtml) {
  const text = contentHtml
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  return text.slice(0, 140);
}

function main() {
  const html = fs.readFileSync(htmlPath, 'utf8');
  const articlesBlock = extractArticlesObject(html);
  const articlesMeta = parseArticlesMeta(articlesBlock);

  if (articlesMeta.length === 0) {
    throw new Error('No articles found in ARTICLES block');
  }

  const exportData = articlesMeta.map((article) => {
    const contentHtml = extractTemplateInnerHtml(html, article.templateId);
    return {
      id: article.id,
      name: article.name,
      content_html: contentHtml,
      excerpt: buildExcerpt(contentHtml),
      cover_url: '',
      is_published: true,
    };
  });

  fs.writeFileSync(outputPath, JSON.stringify(exportData, null, 2), 'utf8');
  console.log(`Exported ${exportData.length} article(s) to ${outputPath}`);
}

try {
  main();
} catch (error) {
  console.error(error.message);
  process.exit(1);
}
