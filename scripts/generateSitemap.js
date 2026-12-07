/**
 * Sitemap generator.
 *
 * Built from scripts/routeContent.js — the same route list the prerenderer
 * uses — so the sitemap can no longer drift from the pages that actually ship.
 *
 * lastmod is content-derived, not "today". Each route's copy is hashed and the
 * hash is kept in scripts/sitemap-lastmod.json; the date only moves when the
 * hash moves. A sitemap that stamps every URL with the build date tells Google
 * nothing, and Google discounts the field accordingly.
 *
 * Routes flagged `noindex` are excluded. <changefreq> and <priority> are
 * omitted deliberately — Google ignores both.
 */

import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { fileURLToPath } from 'url';
import { ROUTE_CONTENT } from './routeContent.js';
import { TOOL_RICH_DATA } from './toolRichData.js';
import { FEATURE_RICH_DATA } from './featureRichData.js';
import { BLOG_RICH_DATA } from './blogRichData.js';
import { COMPANY_RICH_DATA } from './companyRichData.js';
import { GENERATED_PAGE_CONTENT } from './generatedPageContent.js';
import { ROUTED_LOCALES, ROUTE_META_I18N, INDEX_LOCALES } from './routeMetaI18nData.js';

const ALL_RICH_DATA = {
  ...TOOL_RICH_DATA,
  ...FEATURE_RICH_DATA,
  ...BLOG_RICH_DATA,
  ...COMPANY_RICH_DATA
};

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, '..');
const stateFile = path.join(__dirname, 'sitemap-lastmod.json');

const ORIGIN = 'https://qr-generator.online';

const today = () => new Date().toISOString().slice(0, 10);

const hashRoute = (route) => {
  const payload = JSON.stringify({
    title: route.title,
    description: route.description,
    h1: route.h1,
    lead: route.lead,
    sections: route.sections || [],
    // Only present for routes that have extracted copy, so adding this field
    // does not perturb the hash of every other page.
    ...(GENERATED_PAGE_CONTENT[route.path]
      ? { generated: GENERATED_PAGE_CONTENT[route.path] }
      : {}),
    rich: ALL_RICH_DATA[route.path] || null
  });
  return crypto.createHash('sha1').update(payload).digest('hex').slice(0, 16);
};

const enUrl = (p) => (p === '/' ? `${ORIGIN}/` : `${ORIGIN}${p}`);
const localeUrl = (locale, p) => `${ORIGIN}${p === '/' ? `/${locale}` : `/${locale}${p}`}`;

// Full cross-referenced alternate set for a route: English, every locale that
// has translated content for it, and x-default -> English. Every URL in the
// set must list the same alternates, self included.
const alternatesFor = (routePath) => {
  if (!INDEX_LOCALES) return '';
  const links = [{ lang: 'en', href: enUrl(routePath) }];
  for (const locale of ROUTED_LOCALES) {
    if (ROUTE_META_I18N[locale]?.[routePath]) {
      links.push({ lang: locale, href: localeUrl(locale, routePath) });
    }
  }
  if (links.length === 1) return '';
  links.push({ lang: 'x-default', href: enUrl(routePath) });
  return links
    .map((l) => `
    <xhtml:link rel="alternate" hreflang="${l.lang}" href="${escapeXml(l.href)}"/>`)
    .join('');
};

const escapeXml = (s) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

function generateSitemap() {
  const previous = fs.existsSync(stateFile)
    ? JSON.parse(fs.readFileSync(stateFile, 'utf8'))
    : {};

  const seen = new Set();
  const routes = ROUTE_CONTENT.filter((route) => {
    if (route.noindex) return false;
    if (seen.has(route.path)) return false; // defensive: never emit a URL twice
    seen.add(route.path);
    return true;
  });

  const state = {};
  let changed = 0;

  const entries = routes.map((route) => {
    const hash = hashRoute(route);
    const prior = previous[route.path];
    const lastmod = prior && prior.hash === hash ? prior.lastmod : today();
    if (!prior || prior.hash !== hash) changed++;
    state[route.path] = { hash, lastmod };
    const loc = route.path === '/' ? `${ORIGIN}/` : `${ORIGIN}${route.path}`;
    return `  <url>\n    <loc>${escapeXml(loc)}</loc>\n    <lastmod>${lastmod}</lastmod>${alternatesFor(route.path)}\n  </url>`;
  });

  // Phase-1 localized pages: only (locale, path) pairs that actually have
  // translated content — see constants/routeMetaI18n.ts / ROUTE_META_I18N.
  // Tracked under a separate state key (`locale:path`) so an English edit
  // and a translation edit bump their own lastmod independently.
  let localeCount = 0;
  for (const route of INDEX_LOCALES ? routes : []) {
    for (const locale of ROUTED_LOCALES) {
      const localized = ROUTE_META_I18N[locale]?.[route.path];
      if (!localized) continue;
      const stateKey = `${locale}:${route.path}`;
      const hash = crypto.createHash('sha1').update(JSON.stringify(localized)).digest('hex').slice(0, 16);
      const prior = previous[stateKey];
      const lastmod = prior && prior.hash === hash ? prior.lastmod : today();
      if (!prior || prior.hash !== hash) changed++;
      state[stateKey] = { hash, lastmod };
      const localePath = route.path === '/' ? `/${locale}` : `/${locale}${route.path}`;
      entries.push(`  <url>\n    <loc>${escapeXml(ORIGIN + localePath)}</loc>\n    <lastmod>${lastmod}</lastmod>${alternatesFor(route.path)}\n  </url>`);
      localeCount++;
    }
  }

  const xml =
    '<?xml version="1.0" encoding="UTF-8"?>\n' +
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">\n' +
    entries.join('\n') +
    '\n</urlset>\n';

  // public/ is the committed source; dist/ is what this build serves. vite has
  // already copied public/ by the time this runs, so write both.
  const targets = [path.join(rootDir, 'public', 'sitemap.xml')];
  const distDir = path.join(rootDir, 'dist');
  if (fs.existsSync(distDir)) targets.push(path.join(distDir, 'sitemap.xml'));

  targets.forEach((t) => fs.writeFileSync(t, xml, 'utf8'));
  if (!INDEX_LOCALES) {
    for (const [k, v] of Object.entries(previous)) if (k.includes(':') && !(k in state)) state[k] = v;
  }
  fs.writeFileSync(stateFile, JSON.stringify(state, null, 2) + '\n', 'utf8');

  const excluded = ROUTE_CONTENT.filter((r) => r.noindex).map((r) => r.path);
  console.log(
    `🗺️  Sitemap: ${entries.length} URLs (${changed} with a new lastmod), ` +
      `including ${localeCount} localized page(s). ` +
      `Excluded noindex: ${excluded.join(', ')}`
  );
}

generateSitemap();
