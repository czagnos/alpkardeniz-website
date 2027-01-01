"""Build sonrasında, sayfaları internete bağlanmadan doğrula. Python 3.9+."""
from html.parser import HTMLParser
import json
from pathlib import Path
import re
from urllib.parse import urljoin, urlsplit
from xml.etree import ElementTree

ROOT = Path(__file__).resolve().parents[1]


def data(name):
    return json.loads((ROOT / 'src' / 'data' / (name + '.json')).read_text(encoding='utf-8'))


site = data('site')
base = site['url']
menu = data('menu')


class Page(HTMLParser):
    def __init__(self, source):
        super().__init__()
        self.ids, self.urls, self.nodes, self.meta = set(), [], [], {}
        self.title = self.graph = None
        self.titles, self.h1s, self.body = [], 0, []
        self.feed(source)
        self.close()
        self.text = ' '.join(''.join(self.body).split())

    def handle_starttag(self, tag, attrs):
        a = dict(attrs)
        if 'id' in a:
            assert a['id'] not in self.ids, ('Yinelenen id', a['id'])
            self.ids.add(a['id'])
        if tag == 'title':
            self.title = ''
        if tag == 'h1':
            self.h1s += 1
        if tag == 'script' and a.get('type') == 'application/ld+json':
            self.graph = ''
        if tag == 'meta' and 'content' in a:
            key = a.get('name') or a.get('property')
            assert key not in self.meta, key
            self.meta[key] = a['content']
        if tag == 'link' and a.get('rel') == 'canonical':
            assert 'canonical' not in self.meta
            self.meta['canonical'] = a['href']
        if tag == 'img':
            assert all(k in a for k in ('width', 'height', 'alt')), a
        self.urls.extend(a[k] for k in ('href', 'src') if k in a)
        for k in ('srcset', 'imagesrcset'):
            if k in a:
                self.urls.extend(entry.split()[0] for entry in a[k].split(','))

    def handle_data(self, text):
        if self.graph is not None:
            self.graph += text
        elif self.title is not None:
            self.title += text
        else:
            self.body.append(text)

    def handle_endtag(self, tag):
        if tag == 'title':
            self.titles.append(self.title)
            self.title = None
        if tag == 'script' and self.graph is not None:
            self.nodes.extend(json.loads(self.graph)['@graph'])
            self.graph = None

    def node(self, kind):
        result, = [n for n in self.nodes if n['@type'] == kind]
        return result


def check():
    pages = {}
    for file in sorted((ROOT / 'src/pages').glob('*.html')):
        path = '/' if file.stem == 'index' else '/' + file.stem
        source = (ROOT / file.name).read_text(encoding='utf-8')
        assert '{{' not in source, path
        p = pages[path] = Page(source)
        m = p.meta
        assert len(p.titles) == p.h1s == 1 and p.titles[0] == m['og:title'] != '', path
        assert m['description'] == m['og:description'] != '', path
        assert m['canonical'] == m['og:url'] == base + path and 'noindex' not in m['robots'], path
        restaurant = p.node('Restaurant')
        assert restaurant['name'] == site['name'] and restaurant['menu'] == base + '/menu'
        assert restaurant['hasMenu']['@id'] == base + '/menu#menu'
        assert restaurant['address'] == {'@type': 'PostalAddress', **site['address']}
        for value in ('telephone', 'email', 'addressDisplay', 'opens', 'closes'):
            assert site[value] in p.text, (path, value)
        hours, = restaurant['openingHoursSpecification']
        assert all(hours[k] == site[k] for k in ('opens', 'closes'))
        assert p.node('WebSite')['publisher']['@id'] == restaurant['@id']
        assert any(n.get('url') == base + path and n.get('about', {}).get('@id') ==
                   restaurant['@id'] for n in p.nodes), path
        p.urls.extend([m['og:image'], restaurant['logo'], *restaurant['image']])

    urls = [e.text for e in ElementTree.parse(ROOT / 'sitemap.xml').findall('.//{*}loc')]
    assert sorted(urls) == sorted(base + path for path in pages), urls
    assert len({p.titles[0] for p in pages.values()}) == len(pages)
    assert len({p.meta['description'] for p in pages.values()}) == len(pages)
    assert base + '/sitemap.xml' in (ROOT / 'robots.txt').read_text(encoding='utf-8')
    assert 'noindex' in Page((ROOT / 'yorum.html').read_text(encoding='utf-8')).meta['robots']
    summary = (ROOT / 'llms.txt').read_text(encoding='utf-8')
    assert '{{' not in summary and site['addressDisplay'] in summary
    pages['/'].urls.extend(re.findall(r'\]\(([^)]+)\)', summary))
    for path, p in pages.items():
        for href in p.urls:
            u = urlsplit(urljoin(base + path, href))
            if u.netloc != urlsplit(base).netloc:
                continue
            if u.path in pages:
                assert not u.fragment or u.fragment in pages[u.path].ids, (path, href)
            else:
                suffix = '.md' if u.path.startswith('/kvkk-') else ''
                assert (ROOT / (u.path.lstrip('/') + suffix)).is_file(), (path, href)
    print(f'{len(pages)} sayfa, başlıklar, adres, saatler, site haritası ve yerel bağlantılar doğrulandı.')

    p = pages['/menu']
    listed = [it for sec in p.node('Menu')['hasMenuSection'] for it in sec['hasMenuItem']]
    products = [it for sec in menu['sections'] for it in sec['items']]
    assert len(listed) == len(products)
    for item, ld in zip(products, listed):
        key, name, price = item['id'], item['name'], str(item['price'])
        url = base + '/menu#' + key
        assert key in p.ids and '#' + key in p.urls and name == ld['name'], key
        assert url == ld['url'] == ld['@id'] == ld['offers']['url'], key
        assert ld['offers']['price'] == price and ld['offers']['priceCurrency'] == menu['currency'], key
        assert f'{name} {price} TL' in p.text and f'[{name}]({url}) · {price} TL' in summary, key
    guide = pages['/karadeniz-pidesi']
    prices = {it['id']: it['price'] for it in products}
    assert next(link for link in guide.urls if link.startswith('/menu#')) == '/menu#kavurmali'
    assert '/menu#kavurmali' in pages['/'].urls and '/menu#kavurmali' in pages['/sss'].urls
    pair = prices['kavurmali'] + prices['trabzon-peynirli-pide']
    assert f'{pair} TL' in guide.text and f"{menu['eggExtraPrice']} TL" in guide.text
    for href in guide.urls:
        if href.startswith('/menu#'):
            assert str(prices[href.split('#')[1]]) + ' TL' in guide.text, href
    faq = pages['/sss']
    answers = faq.node('FAQPage')['mainEntity']
    assert len(answers) == sum(len(group['items']) for group in data('faq')['groups'])
    for item in answers:
        assert item['name'] in faq.text and item['acceptedAnswer']['text'] in faq.text, item['name']
    print(f'{len(listed)} ürün, fiyatlar, rehber toplamı ve {len(answers)} soru doğrulandı.')


if __name__ == '__main__':
    check()
