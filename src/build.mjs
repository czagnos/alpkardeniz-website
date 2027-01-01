// Statik site üreticisi — bağımlılık yok. Çalıştır: node src/build.mjs
//
// src/pages/*.html  ->  kök dizinde aynı adlı .html (çıktı commit'lenir)
// src/layouts/default.html  ->  _layouts/default.html (KVKK .md sayfaları için Jekyll layout'u)
//
// Sayfa sözdizimi:
//   <!-- { ...json... } -->         dosyanın başında sayfa ayarları (path, nav, title, description)
//   {{ a.b }} / {{{ a.b }}}         değer (kaçışlı / ham)
//   {{> header }}                   src/partials/header.html
//   {{@ menu }}, {{@ faq }}, {{@ jsonld }}, {{@ preload }}, {{@ asset /yol }}   üretilen bloklar
//   <img data-img="ad" sizes="…">   src/data/images.json'dan srcset/width/height eklenir;
//                                   data-eager yoksa loading="lazy" olur (<source data-img> da desteklenir)
//   <!--@head-->…<!--@endhead-->    <head> sonuna eklenir; <!--@body-->…<!--@endbody--> </body> öncesine
import { readFileSync, writeFileSync, readdirSync, existsSync, mkdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const SRC = dirname(fileURLToPath(import.meta.url));
const ROOT = join(SRC, '..');
const readJson = (p) => JSON.parse(readFileSync(join(SRC, p), 'utf8'));

const site = readJson('data/site.json');
const menu = readJson('data/menu.json');
const images = readJson('data/images.json');
const faq = readJson('data/faq.json');

// Ürün bağlantıları, sayfadaki fiyatlar ve JSON-LD aynı kaydı kullanır.
site.hoursDisplay = `Her gün · ${site.opens} – ${site.closes}`;
const slug = (s) => s.toLocaleLowerCase('tr-TR').replace(/ı/g, 'i').normalize('NFD')
  .replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
const products = Object.create(null);
for (const section of menu.sections) {
  for (const item of section.items) {
    if (!item.id || !/^[a-z0-9]+(-[a-z0-9]+)*$/.test(item.id) || products[item.id]) {
      throw new Error(`Ürün bağlantısı eksik, geçersiz veya tekrarlı: ${item.name}`);
    }
    if (!Number.isFinite(item.price) || item.price < 0) throw new Error(`Fiyat geçersiz: ${item.name}`);
    item.url = `/menu#${item.id}`;
    products[item.id] = item;
  }
}

// Yol tarifi (Google Maps URLs): place_id öncelikli, koordinat yedek
site.directionsUrl = `https://www.google.com/maps/dir/?api=1&destination=${site.geo.latitude},${site.geo.longitude}&destination_place_id=${site.googlePlaceId}`;

// Açılış saati + ayrılma eki ("09:00'dan", "11:00'den"): saat okunuşunun son kelimesine göre
site.opensFrom = (() => {
  const [h, m] = site.opens.split(':').map(Number);
  const n = m || h;
  const word = { 0: 'dan', 1: 'den', 2: 'den', 3: 'ten', 4: 'ten', 5: 'ten', 6: 'dan', 7: 'den', 8: 'den', 9: 'dan' };
  const tens = { 0: 'dan', 1: 'dan', 2: 'den', 3: 'dan', 4: 'tan', 5: 'den' };
  return `${site.opens}'${n % 10 ? word[n % 10] : tens[n / 10]}`;
})();

// Menü notlarındaki {{ eggExtraPrice }} gibi değerler menu.json'dan
const menuNote = (note) => note.replace(/\{\{\s*(\w+)\s*\}\}/g, (_, k) => {
  if (menu[k] === undefined) throw new Error(`menu.json'da yok: ${k}`);
  return menu[k];
});

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const get = (ctx, path) => path.split('.').reduce((o, k) => (o == null ? undefined : o[k]), ctx);
const imgPath = (name, w) => `/assets/img/${name}-${w}.webp`;

function assetUrl(path) {
  const hash = createHash('sha1').update(readFileSync(join(ROOT, path))).digest('hex').slice(0, 8);
  return `${path}?v=${hash}`;
}

function srcset(name) {
  const meta = images[name];
  if (!meta) throw new Error(`images.json'da yok: ${name}`);
  return meta.widths.map((w) => `${imgPath(name, w)} ${w}w`).join(', ');
}

// <picture> içindeki <source data-img="ad" media="…" sizes="…">: yalnızca srcset ve boyut eklenir
function expandSource(tag) {
  const name = tag.match(/data-img="([^"]+)"/)[1];
  const meta = images[name];
  if (!meta) throw new Error(`images.json'da yok: ${name}`);
  return tag.replace(/\sdata-img="[^"]+"/, '').replace(/^<source/, `<source srcset="${srcset(name)}" width="${meta.width}" height="${meta.height}"`);
}

function expandImg(tag) {
  const name = tag.match(/data-img="([^"]+)"/)[1];
  const meta = images[name];
  if (!meta) throw new Error(`images.json'da yok: ${name}`);
  const eager = /\sdata-eager\b/.test(tag);
  const fallback = meta.widths.find((w) => w >= 960) || meta.widths[meta.widths.length - 1];
  const attrs = [
    `src="${imgPath(name, fallback)}"`,
    `srcset="${srcset(name)}"`,
    `width="${meta.width}" height="${meta.height}"`,
    eager ? 'fetchpriority="high"' : 'loading="lazy"',
    'decoding="async"',
  ].join(' ');
  return tag.replace(/\sdata-img="[^"]+"/, '').replace(/\sdata-eager\b/, '').replace(/^<img/, `<img ${attrs}`);
}

const fmtPrice = (n) => String(n);

function menuHtml() {
  return menu.sections.map((sec) => {
    const items = sec.items.map((it) => `      <li id="${it.id}" class="menu-item${it.description ? ' menu-item--desc' : ''}">
        <a class="menu-item__name" href="#${it.id}">${esc(it.name)}</a>
        <span class="menu-item__dots" aria-hidden="true"></span>
        <span class="menu-item__price">${fmtPrice(it.price)} <span class="menu-item__unit">TL</span></span>${it.description ? `
        <span class="menu-item__desc">${esc(it.description)}</span>` : ''}
      </li>`).join('\n');
    const note = sec.note ? `\n    <p class="menu-section__note">${esc(menuNote(sec.note))}</p>` : '';
    return `  <section class="menu-section" id="${slug(sec.title)}">
    <div class="menu-section__head">
      <h2 class="menu-section__title">${esc(sec.title)}</h2>
      <span class="menu-section__line"></span>
    </div>
    <ul class="menu-list">
${items}
    </ul>${note}
  </section>`;
  }).join('\n');
}

function priceRange() {
  const prices = menu.sections.flatMap((s) => s.items.map((i) => i.price));
  return `${Math.min(...prices)}–${Math.max(...prices)} TRY`;
}

function restaurantLd() {
  const ld = {
    '@type': 'Restaurant',
    '@id': `${site.url}/#restaurant`,
    name: site.name,
    description: site.description,
    url: `${site.url}/`,
    logo: `${site.url}/assets/img/logo.png`,
    image: [
      `${site.url}/assets/img/og-image.jpg`,
      `${site.url}${imgPath('pide-sofrasi', 1000)}`,
      `${site.url}${imgPath('sucuklu-kasarli', 1001)}`,
      `${site.url}${imgPath('kapali-pide-tugla', 1000)}`,
    ],
    telephone: site.telephone,
    email: site.email,
    address: { '@type': 'PostalAddress', ...site.address },
    hasMap: site.mapsUrl,
    openingHoursSpecification: [{
      '@type': 'OpeningHoursSpecification',
      dayOfWeek: ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'],
      opens: site.opens,
      closes: site.closes,
    }],
    servesCuisine: site.servesCuisine,
    priceRange: priceRange(),
    currenciesAccepted: menu.currency,
    foundingDate: site.foundingDate,
    menu: `${site.url}/menu`,
    hasMenu: { '@id': `${site.url}/menu#menu`, '@type': 'Menu', url: `${site.url}/menu` },
    acceptsReservations: `${site.url}/rezervasyon`,
    sameAs: [site.instagram, site.mapsUrl, site.facebook],
    paymentAccepted: site.paymentAccepted,
  };
  if (site.geo) ld.geo = { '@type': 'GeoCoordinates', ...site.geo };
  return ld;
}

function menuLd() {
  return {
    '@type': 'Menu',
    '@id': `${site.url}/menu#menu`,
    name: `${site.name} – Menü ve fiyatlar`,
    url: `${site.url}/menu`,
    inLanguage: 'tr',
    hasMenuSection: menu.sections.map((sec) => ({
      '@type': 'MenuSection',
      '@id': `${site.url}/menu#${slug(sec.title)}`,
      name: sec.title,
      ...(sec.note ? { description: menuNote(sec.note) } : {}),
      hasMenuItem: sec.items.map((it) => ({
        '@type': 'MenuItem',
        '@id': site.url + it.url,
        url: site.url + it.url,
        name: it.name,
        ...(it.description ? { description: it.description } : {}),
        offers: { '@type': 'Offer', price: String(it.price), priceCurrency: menu.currency, url: site.url + it.url },
      })),
    })),
  };
}

function webPageLd(page) {
  const type = page.contactJsonLd ? 'ContactPage' : page.nav === 'story' ? 'AboutPage' : 'WebPage';
  return {
    '@type': type,
    '@id': `${site.url}${page.path}#webpage`,
    url: site.url + page.path,
    name: page.title,
    inLanguage: 'tr',
    description: page.description,
    isPartOf: { '@id': `${site.url}/#website` },
    about: { '@id': `${site.url}/#restaurant` },
    mainEntity: { '@id': page.menuJsonLd ? `${site.url}/menu#menu` : `${site.url}/#restaurant` },
  };
}

// SSS: görünen HTML ve FAQPage JSON-LD aynı kaynaktan (src/data/faq.json).
// Cevap blokları: metin -> <p>, { list: [...] } -> <ul>. Metindeki {{ site.x }} / {{ menu.x }} doldurulur.
const fillData = (s, encode = String) => s.replace(/\{\{\s*([\w.-]+)\s*\}\}/g, (_, p) => {
  const v = get({ site, menu, products }, p);
  if (v === undefined) throw new Error(`Tanımsız veri: ${p}`);
  return encode(v);
});
const faqFill = (s) => fillData(s, esc);
const faqText = (html) => html.replace(/<[^>]+>/g, '')
  .replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
const faqBlocks = (a) => a.map((b) => (typeof b === 'string' ? { p: faqFill(b) } : { list: b.list.map(faqFill) }));

const answerText = (a) => faqBlocks(a).map((b) => (b.p ? faqText(b.p) : b.list.map(faqText).join(' '))).join(' ');

function faqHtml() {
  return faq.groups.map((g) => {
    const items = g.items.map((it) => {
      const body = faqBlocks(it.a).map((b) => (b.p
        ? `      <p class="faq__a">${b.p}</p>`
        : `      <ul class="faq__list">\n${b.list.map((li) => `        <li>${li}</li>`).join('\n')}\n      </ul>`)).join('\n');
      return `    <div class="faq__item">\n      <h3 class="faq__q">${esc(it.q)}</h3>\n${body}\n    </div>`;
    }).join('\n');
    return `  <section class="menu-section">
    <div class="menu-section__head">
      <h2 class="menu-section__title">${esc(g.title)}</h2>
      <span class="menu-section__line"></span>
    </div>
${items}
  </section>`;
  }).join('\n');
}

function faqLd(page) {
  return {
    ...webPageLd(page),
    '@type': 'FAQPage',
    mainEntity: faq.groups.flatMap((g) => g.items.map((it) => ({
      '@type': 'Question',
      name: it.q,
      acceptedAnswer: {
        '@type': 'Answer',
        text: answerText(it.a),
      },
    }))),
  };
}

function jsonLd(page) {
  const graph = [restaurantLd(), {
    '@type': 'WebSite', '@id': `${site.url}/#website`, name: site.name, url: `${site.url}/`,
    publisher: { '@id': `${site.url}/#restaurant` }, inLanguage: 'tr',
  }];
  if (page.menuJsonLd) graph.push(menuLd());
  // KVKK sayfalarındaki Liquid değişkenleri JSON'a taşınmamalı.
  if (page.nav) graph.push(page.faqJsonLd ? faqLd(page) : webPageLd(page));
  const json = JSON.stringify({ '@context': 'https://schema.org', '@graph': graph }, null, 2).replace(/</g, '\\u003c');
  return `<script type="application/ld+json">\n${json}\n</script>`;
}

function preload(page) {
  if (!page.preload) return '';
  return [].concat(page.preload).map(({ img, sizes, media }) =>
    `<link rel="preload" as="image" type="image/webp" imagesrcset="${srcset(img)}" imagesizes="${sizes}"${media ? ` media="${media}"` : ''} fetchpriority="high">\n`).join('');
}

function render(tpl, ctx) {
  let out = tpl;
  for (let i = 0; i < 5 && /\{\{>/.test(out); i++) {
    out = out.replace(/\{\{>\s*([\w-]+)\s*\}\}/g, (_, n) => readFileSync(join(SRC, 'partials', `${n}.html`), 'utf8'));
  }
  // sayfaya özel head/body blokları da @-bloklarından önce yerleşmeli
  out = out.replace('{{{ headStart }}}', ctx.headStart).replace('{{{ bodyEnd }}}', ctx.bodyEnd);
  out = out.replace(/\{\{@\s*(\w+)\s*([^}]*?)\s*\}\}/g, (_, fn, arg) => {
    switch (fn) {
      case 'menu': return menuHtml();
      case 'faq': return faqHtml();
      case 'jsonld': return jsonLd(ctx.page);
      case 'preload': return preload(ctx.page);
      case 'asset': return assetUrl(arg);
      default: throw new Error(`bilinmeyen blok: ${fn}`);
    }
  });
  out = out.replace(/\{\{\{\s*([\w.]+)\s*\}\}\}/g, (_, p) => get(ctx, p) ?? '');
  out = out.replace(/\{\{\s*([\w.-]+)\s*\}\}/g, (_, p) => {
    const v = get(ctx, p);
    if (v === undefined) throw new Error(`tanımsız değer: ${p}`);
    return esc(v);
  });
  return out
    .replace(/<source\b[^>]*\bdata-img="[^"]+"[^>]*>/g, expandSource)
    .replace(/<img\b[^>]*\bdata-img="[^"]+"[^>]*>/g, expandImg);
}

const GALLERY_SIZES = '(min-width: 1240px) 379px, (min-width: 884px) calc((100vw - 104px) / 3), (min-width: 600px) calc((100vw - 80px) / 2), calc(100vw - 56px)';

// sitemap.xml: lastmod yalnızca sayfanın çıktısı değiştiğinde bugünün tarihine güncellenir
const sitemapPath = join(ROOT, 'sitemap.xml');
const oldSitemap = existsSync(sitemapPath) ? readFileSync(sitemapPath, 'utf8') : '';
const oldLastmod = (loc) => (oldSitemap.match(new RegExp(`<loc>${loc}</loc>\\s*<lastmod>([^<]+)</lastmod>`)) || [])[1];
const today = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Istanbul' }).format(new Date());
const sitemapEntries = [];

for (const file of readdirSync(join(SRC, 'pages')).filter((f) => f.endsWith('.html'))) {
  let raw = readFileSync(join(SRC, 'pages', file), 'utf8');
  const fm = raw.match(/^<!--\s*(\{[\s\S]*?\})\s*-->\n/);
  if (!fm) throw new Error(`${file}: sayfa ayarları (JSON yorum) eksik`);
  const page = JSON.parse(fm[1]);
  page.description = fillData(page.description);
  raw = raw.slice(fm[0].length);
  const block = (name) => {
    const m = raw.match(new RegExp(`<!--@${name}-->\\n?([\\s\\S]*?)<!--@end${name}-->\\n?`));
    if (!m) return '';
    raw = raw.replace(m[0], '');
    return m[1];
  };
  const headExtra = block('head');
  const bodyEnd = block('body');
  const nav = { [page.nav]: ' aria-current="page"' };
  const ctx = {
    site, menu, products, page, nav, bodyEnd,
    pairPrice: products['kapali-kiymali-pide'].price + products['trabzon-peynirli-pide'].price,
    canonical: site.url + page.path,
    gallerySizes: GALLERY_SIZES,
    headStart: headExtra,
  };
  const html = render(readFileSync(join(SRC, 'partials', 'head.html'), 'utf8') + raw, ctx).trimEnd() + '\n';
  const outPath = join(ROOT, file);
  const changed = !existsSync(outPath) || readFileSync(outPath, 'utf8') !== html;
  writeFileSync(outPath, html);
  sitemapEntries.push({ loc: ctx.canonical, lastmod: (!changed && oldLastmod(ctx.canonical)) || today });
  console.log(`${file}  ${(Buffer.byteLength(html) / 1024).toFixed(1)} KB`);
}

// Jekyll layout'u (_layouts/default.html): KVKK .md sayfaları aynı head/header/footer ile açılsın.
// Başlık, açıklama, adres ve içerik sayfanın front matter'ından Liquid ile gelir.
{
  const mark = (k) => `\u0001${k}\u0001`;
  const page = { title: mark('title'), description: mark('description'), path: mark('path') };
  const ctx = { site, page, nav: {}, bodyEnd: '', canonical: site.url + page.path, gallerySizes: GALLERY_SIZES, headStart: '' };
  const tpl = readFileSync(join(SRC, 'partials', 'head.html'), 'utf8') + readFileSync(join(SRC, 'layouts', 'default.html'), 'utf8');
  const html = render(tpl, ctx)
    .replaceAll(mark('title'), '{{ page.title | escape }}')
    .replaceAll(mark('description'), '{{ page.description | escape }}')
    .replaceAll(mark('path'), "{{ page.url | remove: '.html' }}")
    .replace('<!--@content-->', '{{ content }}');
  const liquid = html.match(/\{\{.*?\}\}|\{%.*?%\}/g);
  if (liquid.some((t) => !/^\{\{ (page\.|content)/.test(t))) throw new Error(`layout'ta beklenmeyen Liquid: ${liquid}`);
  mkdirSync(join(ROOT, '_layouts'), { recursive: true });
  writeFileSync(join(ROOT, '_layouts', 'default.html'), html);
  console.log(`_layouts/default.html  ${(Buffer.byteLength(html) / 1024).toFixed(1)} KB`);
}

const order = ['/', '/menu', '/karadeniz-pidesi', '/hikayemiz', '/rezervasyon', '/iletisim', '/sss'].map((p) => site.url + p);
sitemapEntries.sort((a, b) => order.indexOf(a.loc) - order.indexOf(b.loc));
writeFileSync(sitemapPath, `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${sitemapEntries.map((e) => `  <url>\n    <loc>${e.loc}</loc>\n    <lastmod>${e.lastmod}</lastmod>\n  </url>`).join('\n')}
</urlset>
`);
console.log(`sitemap.xml  ${sitemapEntries.length} URL`);

// Bu düz metin özeti de ziyaretçiye gösterdiğimiz aynı verilerden üretilir.
const summary = [
  `# ${site.name}`, '', `> ${site.description}`, '',
  `- ${site.addressDisplay} · [Harita](${site.mapsUrl})`,
  `- ${site.hoursDisplay}. ${site.holidayNote}`,
  `- ${site.arrival} ${site.parking}`,
  `- ${site.telephone} · ${site.email} · [Instagram](${site.instagram})`,
  '', '## Sayfalar', '',
  ...[
    ['Ana sayfa', '/'], ['Menü ve fiyatlar', '/menu'],
    ['Açık, kapalı ve yuvarlak pide rehberi', '/karadeniz-pidesi'],
    ['Tirebolu’dan Bakırköy’e', '/hikayemiz'], ['Rezervasyon talebi', '/rezervasyon'],
    ['İletişim ve yol tarifi', '/iletisim'], ['Sıkça sorulan sorular', '/sss'],
  ].map(([label, path]) => `- [${label}](${site.url}${path})`),
];
for (const sec of menu.sections) {
  summary.push('', '## ' + sec.title, '');
  for (const item of sec.items) {
    summary.push(`- [${item.name}](${site.url}${item.url}) · ${fmtPrice(item.price)} TL${item.description ? ' · ' + item.description : ''}`);
  }
  if (sec.note) summary.push('', menuNote(sec.note));
}
for (const group of faq.groups.filter(g => g.summary)) {
  summary.push('', '## ' + group.title, '');
  for (const item of group.items) summary.push(`- ${item.q} ${answerText(item.a)}`);
}
writeFileSync(join(ROOT, 'llms.txt'), summary.join('\n') + '\n');
console.log(`llms.txt  ${Object.keys(products).length} ürün`);
