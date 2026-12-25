#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
Gộp file research trong folder Inbox vào GTM_Prospect_Database.xlsx.

Cách chạy (từ folder "Consolidated Database"):
    python3 tools/gtm_merge.py            # gộp mọi file trong Inbox
    python3 tools/gtm_merge.py --dry-run  # chỉ xem trước kết quả, không ghi file

Quy tắc key (không ai phải tự đặt ID):
    Account  = root domain website (fiserv.com), nếu không có thì tên công ty đã chuẩn hoá + country (fiserv|us)
    Prospect = LinkedIn /in/<slug>, nếu không có thì email, nếu không có nữa thì tên người + account key
Các cặp "na ná" được đưa vào sheet "Cần kiểm tra". Bạn điền Yes/No ở cột "Gộp? (Yes/No)",
lần chạy sau script sẽ gộp (Yes) hoặc ghi nhớ là giữ riêng (No).
Chỉ cần thư viện openpyxl.
"""
import re, sys, csv, shutil, unicodedata, difflib, datetime as dt
from pathlib import Path
from collections import Counter, defaultdict

STATUS_RANK = {'Target': 0, 'Outreach': 1, 'Meeting': 2, 'Qualified Lead': 3}
FREE_MAIL = {'gmail.com', 'yahoo.com', 'hotmail.com', 'outlook.com', 'bigpond.com', 'icloud.com', 'live.com', 'me.com', 'web3.com', 'yahoo.com.sg',
             'hotmail.co.th', 'googlemail.com', 'protonmail.com', 'proton.me', 'aol.com', 'msn.com', 'qq.com', '163.com', 'yahoo.co.uk', 'hotmail.co.uk'}


def s(v):
    if v is None: return ''
    if isinstance(v, float) and v != v: return ''
    if isinstance(v, (dt.date, dt.datetime)): return v.isoformat()[:10]
    t = str(v).strip()
    return '' if t.lower() in ('nan', 'nat', '-', '—', 'none', 'n/a', 'na', '\xa0') else t


def todate(v):
    if v is None or s(v) == '': return None
    if isinstance(v, dt.datetime): return v.date()
    if isinstance(v, dt.date): return v
    if isinstance(v, (int, float)) and 30000 < v < 60000:
        return (dt.datetime(1899, 12, 30) + dt.timedelta(days=float(v))).date()
    t = s(v)[:10]
    for fmt in ('%Y-%m-%d', '%d/%m/%Y', '%d-%m-%Y', '%m/%d/%Y', '%Y/%m/%d'):
        try: return dt.datetime.strptime(t, fmt).date()
        except ValueError: pass
    return None


def ckey(name):
    n = s(name).lower()
    n = re.sub(r'\(.*?\)', ' ', n)
    n = n.replace('&', ' and ')
    n = re.sub(SUFFIX, ' ', n)
    n = re.sub(r'[^a-z0-9]', '', n)
    return n

def dom(url_or_email):
    t = s(url_or_email).lower()
    if not t: return ''
    if '@' in t:
        t = t.split('<')[-1].split('@')[-1].strip(' >;,')
    else:
        t = re.sub(r'^https?://', '', t).split('/')[0].split('?')[0]
    t = t.replace('www.', '').strip()
    if 'linkedin.com' in t or '.' not in t or ' ' in t: return ''
    return t

def li_key(u):
    t = s(u).lower()
    m = re.search(r'linkedin\.com/in/([^/?#]+)', t)
    return m.group(1) if m else ''

COUNTRY_MAP = {'au': 'Australia', 'australia': 'Australia', 'sg': 'Singapore', 'singapore': 'Singapore', 'hongkong': 'Hong Kong', 'hong kong': 'Hong Kong',
               'thailand': 'Thailand', 'malaysia': 'Malaysia', 'vietnam': 'Vietnam', 'cambodia': 'Cambodia', 'indonesia': 'Indonesia', 'south korea': 'South Korea',
               'philippines': 'Philippines', 'china': 'China', 'switzerland': 'Switzerland', 'taiwan': 'Taiwan', 'fiji': 'Fiji', 'middle east': 'Middle East',
               'india': 'India', 'saudi arabia': 'Saudi Arabia', 'belgium': 'Belgium', 'sweden': 'Sweden', 'germany (global operations)': 'Germany', 'spain': 'Spain',
               'japan': 'Japan', 'new zealand': 'New Zealand', 'nz': 'New Zealand', 'myanmar': 'Myanmar',
               'uae': 'United Arab Emirates', 'united arab emirated': 'United Arab Emirates', 'united arab emirates': 'United Arab Emirates', 'dubai': 'United Arab Emirates',
               'abu dhabi': 'United Arab Emirates', 'us': 'United States', 'usa': 'United States', 'united states': 'United States', 'uk': 'United Kingdom',
               'united kingdom': 'United Kingdom', 'viet nam': 'Vietnam', 'ksa': 'Saudi Arabia',
               'united kindom': 'United Kingdom', 'england': 'United Kingdom', 'the usa': 'United States', 'new york': 'United States', 'czechia': 'Czech Republic',
               'korea': 'South Korea', 'macau': 'Macau', 'turkiye': 'Turkey', 'wellington': 'New Zealand', 'france': 'France', 'germany': 'Germany', 'georgia': 'Georgia', 'lahore': 'Pakistan',
               'date of status change': '', 'tbd': ''}
TLD = {'.th': 'Thailand', '.my': 'Malaysia', '.sg': 'Singapore', '.vn': 'Vietnam', '.hk': 'Hong Kong', '.au': 'Australia', '.kh': 'Cambodia', '.id': 'Indonesia',
       '.ph': 'Philippines', '.kr': 'South Korea', '.tw': 'Taiwan', '.jp': 'Japan', '.nz': 'New Zealand', '.mm': 'Myanmar', '.cn': 'China', '.in': 'India'}
AU_CITIES = ['sydney', 'melbourne', 'brisbane', 'perth', 'adelaide', 'canberra', 'nsw', 'vic', 'qld', 'hobart', 'parramatta', 'north sydney', 'gold coast', 'newcastle']
def country_norm(v):
    t = s(v).lower().replace('thaiLand', 'thailand')
    if not t: return ''
    if t in COUNTRY_MAP: return COUNTRY_MAP[t]
    if t.startswith('france and'): return 'France'
    if any(c in t for c in AU_CITIES) or ', au' in t: return 'Australia'
    for k, val in COUNTRY_MAP.items():
        if len(k) > 3 and k in t: return val
    return s(v).title()
def country_from_domain(d):
    for k, v in TLD.items():
        if d.endswith(k): return v
    return ''
REGION = {'Australia': 'ANZ', 'New Zealand': 'ANZ', 'Fiji': 'ANZ', 'Singapore': 'SEA', 'Thailand': 'SEA', 'Malaysia': 'SEA', 'Vietnam': 'SEA', 'Cambodia': 'SEA',
          'Indonesia': 'SEA', 'Philippines': 'SEA', 'Myanmar': 'SEA', 'Hong Kong': 'North Asia', 'Taiwan': 'North Asia', 'South Korea': 'North Asia', 'Japan': 'North Asia',
          'China': 'North Asia', 'India': 'South Asia', 'Saudi Arabia': 'Middle East', 'Middle East': 'Middle East', 'Switzerland': 'Europe', 'Belgium': 'Europe',
          'Sweden': 'Europe', 'Germany': 'Europe', 'Spain': 'Europe', 'France': 'Europe', 'Netherlands': 'Europe', 'United Kingdom': 'Europe', 'Norway': 'Europe',
          'Denmark': 'Europe', 'Poland': 'Europe', 'Panama': 'Americas', 'United States': 'Americas', 'Mexico': 'Americas', 'Chile': 'Americas', 'Brazil': 'Americas',
          'Argentina': 'Americas', 'Morocco': 'Africa', 'Egypt': 'Africa', 'United Arab Emirates': 'Middle East', 'Sri Lanka': 'South Asia',
          'Kuwait': 'Middle East', 'Qatar': 'Middle East', 'Bahrain': 'Middle East', 'Oman': 'Middle East', 'Israel': 'Middle East', 'Jordan': 'Middle East', 'Turkey': 'Europe',
          'Portugal': 'Europe', 'Ireland': 'Europe', 'Italy': 'Europe', 'Finland': 'Europe', 'Austria': 'Europe', 'Romania': 'Europe', 'Cyprus': 'Europe', 'Estonia': 'Europe',
          'Lithuania': 'Europe', 'Latvia': 'Europe', 'Czech Republic': 'Europe', 'Hungary': 'Europe', 'Greece': 'Europe', 'Serbia': 'Europe', 'Luxembourg': 'Europe', 'Bulgaria': 'Europe',
          'Ukraine': 'Europe', 'Croatia': 'Europe', 'Slovakia': 'Europe', 'Slovenia': 'Europe', 'Malta': 'Europe', 'Canada': 'Americas', 'Colombia': 'Americas', 'Peru': 'Americas',
          'South Africa': 'Africa', 'Nigeria': 'Africa', 'Kenya': 'Africa', 'Tanzania': 'Africa', 'Mauritius': 'Africa', 'Ghana': 'Africa', 'Pakistan': 'South Asia', 'Bangladesh': 'South Asia',
          'Nepal': 'South Asia', 'Lebanon': 'Middle East', 'Uruguay': 'Americas', 'Guatemala': 'Americas', 'Liechtenstein': 'Europe', 'Georgia': 'Central Asia', 'Macau': 'North Asia', 'Venezuela': 'Americas', 'Uzbekistan': 'Central Asia', 'Kazakhstan': 'Central Asia', 'Azerbaijan': 'Central Asia', 'Mongolia': 'North Asia'}

IND_RULES = [
    ('BFSI', r'bfsi'),
    ('Insurance', r'insur|underwrit|claims'),
    ('Fintech & Payments', r'fintech|payment|lending|mortgage|wealth|trading|open banking|bnpl|neobank|kyc|regtech|superannuation|retirement fund|finance broker|financial services|baas|clearing|robo[- ]?advi'),
    ('BFSI', r'bfsi|bank|finance|financial'),
    ('HR Tech', r'\bhr\b|hr ?tech|payroll|workforce|recruit|employment'),
    ('Healthcare & HealthTech', r'health|medic|medtech|pharma|clinic|hospital|aged care|allied'),
    ('Education & EdTech', r'edtech|educat|school|learning|training|university'),
    ('IT Services & Consulting', r'it services|consult|system integrat|\bsi\b|msp|managed service|software engineering|servicenow|microsoft|salesforce|data & ai|data/ai|data consult|analytics consult|cloud|cyber|\bit\b|technology consult|digital agency|digital consult|outsourc|advisory'),
    ('Software & SaaS', r'saas|software|platform|product|ai service|\bai\b'),
    ('Logistics & Transport', r'logistic|transport|freight|shipping|supply chain|fleet|cargo|express'),
    ('Manufacturing', r'manufact|machinery|industrial|engineering services|electronics'),
    ('Retail & Ecommerce', r'retail|ecommerce|e-commerce|consumer|loyalty'),
    ('Energy & Utilities', r'energy|utilit|power|solar|renewable|oil|gas'),
    ('ESG & Sustainability', r'esg|sustainab|carbon|climate'),
    ('Telco & Media', r'communication|telco|telecom|media|advert|marketing'),
    ('Hospitality & F&B', r'hospitality|hotel|food|beverage|restaurant|f&b'),
    ('Government & Non-profit', r'government|ministry|public sector|ymca|non-profit|charity|council'),
    ('Real Estate & Construction', r'real estate|property|construction|infrastructure'),
]
def industry_norm(*vals):
    t = ' | '.join(s(v).lower() for v in vals if s(v))
    if not t: return ''
    for name, rx in IND_RULES:
        if re.search(rx, t): return name
    return 'Other'

def size_band(v):
    t = s(v).lower().replace(',', '')
    if not t: return ''
    nums = [int(x) for x in re.findall(r'\d+', t) if int(x) < 1000000]
    if '+' in t and nums: n = nums[0]
    elif len(nums) >= 2: n = (nums[0] + nums[1]) / 2
    elif nums: n = nums[0]
    else: return ''
    if 'k' in t and n < 100: n *= 1000
    if n <= 10: return '1-10'
    if n <= 50: return '11-50'
    if n <= 200: return '51-200'
    if n <= 500: return '201-500'
    if n <= 1000: return '501-1000'
    return '1000+'

def seniority(title):
    t = s(title).lower()
    if not t: return ''
    if re.search(r'\bc[eotfirpd]o\b|chief|founder|owner|president|managing director|\bmd\b|partner|group ceo|director & ceo', t): return 'C-level / Founder'
    if re.search(r'\bvp\b|vice president|director|head', t): return 'VP / Director / Head'
    if re.search(r'manager|lead|principal|senior', t): return 'Manager / Lead'
    return 'Individual contributor'


SEG_IND = {'Fintech & Payments': 'Fintech', 'BFSI': 'BFSI', 'Insurance': 'Insurance', 'IT Services & Consulting': 'IT Services', 'HR Tech': 'HR Tech',
           'Healthcare & HealthTech': 'HealthTech', 'Education & EdTech': 'EdTech', 'Software & SaaS': 'Software/SaaS', 'Logistics & Transport': 'Logistics',
           'Manufacturing': 'Manufacturing', 'Retail & Ecommerce': 'Retail/Ecom', 'Energy & Utilities': 'Energy', 'ESG & Sustainability': 'ESG',
           'Telco & Media': 'Telco/Media', 'Hospitality & F&B': 'Hospitality', 'Government & Non-profit': 'Gov/Non-profit', 'Real Estate & Construction': 'Real Estate', 'Other': 'Other'}
CC2 = {'Australia': 'AU', 'Singapore': 'SG', 'Thailand': 'TH', 'Hong Kong': 'HK', 'Malaysia': 'MY', 'Vietnam': 'VN', 'France': 'FR', 'New Zealand': 'NZ',
       'Indonesia': 'ID', 'Philippines': 'PH', 'United States': 'US', 'United Kingdom': 'UK', 'Germany': 'DE', 'Netherlands': 'NL', 'Switzerland': 'CH',
       'Japan': 'JP', 'South Korea': 'KR', 'China': 'CN', 'India': 'IN', 'Cambodia': 'KH', 'Taiwan': 'TW', 'United Arab Emirates': 'UAE', 'Saudi Arabia': 'KSA',
       'Canada': 'CA', 'Poland': 'PL', 'Sweden': 'SE', 'Spain': 'ES', 'Denmark': 'DK', 'Belgium': 'BE', 'Portugal': 'PT', 'Ireland': 'IE', 'Italy': 'IT', 'Finland': 'FI', 'Israel': 'IL'}
def segment(a):
    c = CC2.get(a.get('Country', ''), a.get('Country', '') or '?')
    if a.get('Business line') == 'ESG': return f'ESG {c}'
    at = a.get('Account type', '')
    if at.startswith('Partner') and a.get('Industry') in ('IT Services & Consulting', ''): return f'IT Consulting/SI {c}'
    if at == 'Advisor': return f'Advisor {c}'
    return f'{SEG_IND.get(a.get("Industry", ""), "Chưa phân loại")} {c}'

def region(c):
    if c in REGION: return REGION[c]
    if 'United Kingdom' in c: return 'Europe'
    return 'Other' if c else ''



# =====================================================================================================================
# Keys
# =====================================================================================================================
MULTI_SLD = {'com', 'co', 'net', 'org', 'gov', 'edu', 'ac', 'or', 'in', 'go', 'ne', 'mil', 'biz'}


def num(v):
    try: return float(v) if s(v) else 0
    except (TypeError, ValueError): return 0


def strip_accents(t):
    t = s(t).replace('đ', 'd').replace('Đ', 'D')
    return ''.join(c for c in unicodedata.normalize('NFKD', t) if not unicodedata.combining(c))


def root_domain(v):
    """'https://www.au.fiserv.com/x' -> 'fiserv.com'; 'a@b.com.au' -> 'b.com.au'. Free mail / LinkedIn -> ''."""
    d = dom(v)
    if not d: return ''
    d = d.split(':')[0].strip('.')
    if d in FREE_MAIL: return ''
    parts = d.split('.')
    if len(parts) <= 2: return d
    if len(parts[-1]) == 2 and parts[-2] in MULTI_SLD: return '.'.join(parts[-3:])
    return '.'.join(parts[-2:])


LEGAL = (r'\b(pty|ltd|limited|inc|incorporated|llc|llp|lp|pte|plc|co|corp|corporation|company|sdn|bhd|berhad|group|holdings?|jsc|'
         r'gmbh|ag|sa|sas|sarl|srl|spa|bv|nv|kk|tbk|pt|ab|as|asa|oy|aps|public|the|joint stock|cong ty|co phan|tnhh|mtv|'
         r'asia[- ]pacific|apac|australia|au|sg|singapore|vietnam|viet nam|thailand|malaysia|hong kong|hk|uk|usa|us)\b')


def name_tokens(name):
    n = strip_accents(name).lower()
    n = re.sub(r'\(.*?\)', ' ', n)
    n = n.replace('&', ' and ')
    n = re.sub(r'[^a-z0-9 ]', ' ', n)
    n = re.sub(LEGAL, ' ', n)
    return [w for w in n.split() if w]


def name_norm(name):
    return ''.join(name_tokens(name))


def country_code(c):
    c = s(c)
    if not c: return ''
    return CC2.get(c, c).lower().replace(' ', '')


def host(v):
    d = dom(v)
    d = d.split(':')[0].strip('.') if d else ''
    return '' if not d or d in FREE_MAIL else d


def account_key(a):
    d = host(a.get('Website'))
    if d: return d
    n = name_norm(a.get('Company')) or re.sub(r'\W', '', strip_accents(a.get('Company')).lower())
    return f"{n}|{country_code(a.get('Country')) or '?'}"


def person_norm(n):
    return re.sub(r'[^a-z]', '', strip_accents(n).lower())


def prospect_key(p, akey):
    li = li_key(p.get('LinkedIn'))
    if li: return 'li:' + li
    e = s(p.get('Email')).lower()
    if '@' in e: return e
    return f"{person_norm(p.get('Full name'))}@{akey}"


# =====================================================================================================================
# Column aliases for research files
# =====================================================================================================================
ALIASES = {
    'company': ['company', 'company name', 'account', 'account name', 'organization', 'organisation', 'org', 'cong ty', 'ten cong ty',
                'business name', 'employer', 'current company', 'company legal name', 'brand'],
    'website': ['website', 'domain', 'company website', 'company domain', 'url', 'web', 'site', 'website url', 'company url', 'homepage'],
    'company_linkedin': ['company linkedin', 'company linkedin url', 'linkedin company', 'linkedin company url', 'company li', 'linkedin page'],
    'country': ['country', 'quoc gia', 'hq country', 'headquarters country', 'market', 'nuoc', 'country region', 'company country'],
    'city': ['city', 'hq city', 'thanh pho', 'headquarters', 'hq', 'state', 'region city'],
    'location': ['location', 'hq location', 'address', 'dia chi', 'company location'],
    'industry': ['industry', 'nganh', 'sector', 'vertical', 'category', 'linh vuc', 'industry sector'],
    'segment': ['segment', 'sub segment', 'niche'],
    'employees': ['employees', 'headcount', 'employee count', 'company size', 'size', 'no of employees', 'number of employees', 'staff',
                  'nhan su', 'quy mo', 'est employee count', 'employee size', 'team size'],
    'revenue': ['revenue', 'annual revenue', 'doanh thu', 'arr'],
    'account_type': ['account type', 'type', 'loai', 'company type'],
    'business_line': ['business line'],
    'priority': ['priority', 'tier', 'priority tier'],
    'fit': ['fit', 'fit score', 'icp fit', 'score', 'icp score'],
    'signal': ['why now', 'signal', 'signals', 'trigger', 'buying signal', 'why now signal', 'reason', 'why', 'evidence', 'trigger event'],
    'angle': ['outreach angle', 'angle', 'pitch', 'hook', 'talking point'],
    'next': ['next action', 'next step', 'next steps'],
    'full_name': ['full name', 'name', 'prospect', 'prospect name', 'contact', 'contact name', 'person', 'nguoi lien he', 'ho ten', 'ho va ten',
                  'decision maker', 'stakeholder', 'person name', 'lead name'],
    'first_name': ['first name', 'firstname', 'given name'],
    'last_name': ['last name', 'lastname', 'surname', 'family name'],
    'title': ['title', 'job title', 'position', 'role', 'chuc danh', 'chuc vu', 'designation', 'job role'],
    'email': ['email', 'email address', 'work email', 'e mail', 'business email'],
    'phone': ['phone', 'mobile', 'phone number', 'sdt', 'so dien thoai', 'tel'],
    'linkedin': ['linkedin', 'linkedin url', 'person linkedin', 'linkedin profile', 'profile', 'profile url', 'li', 'linkedin link',
                 'contact linkedin', 'personal linkedin', 'prospect linkedin'],
    'status': ['status', 'trang thai', 'stage', 'lead status'],
    'owner': ['owner', 'pic', 'owner pic', 'contact owner', 'bdm', 'assigned to'],
    'notes': ['notes', 'note', 'ghi chu', 'comment', 'comments', 'remarks', 'summary', 'description', 'mo ta', 'about', 'tagline'],
    'source': ['source', 'nguon', 'llm', 'tool', 'research source', 'researched by', 'data source'],
}
ALIAS_IDX = {a: k for k, al in ALIASES.items() for a in al}


def norm_header(h):
    return re.sub(r'\s+', ' ', re.sub(r'[^a-z0-9]', ' ', strip_accents(h).lower())).strip()


def map_headers(headers):
    m = {}
    for i, h in enumerate(headers):
        k = ALIAS_IDX.get(norm_header(h))
        if k and k not in m.values(): m[i] = k
    fields = set(m.values())
    # an account-only list often calls the company column "Name"
    if 'company' not in fields and 'full_name' in fields and not fields & {'title', 'email', 'linkedin', 'first_name'}:
        for i, k in m.items():
            if k == 'full_name': m[i] = 'company'
    if 'location' in m.values() and 'country' not in m.values():
        for i, k in list(m.items()):
            if k == 'location': m[i] = 'country'
    return m


def map_status(v):
    t = s(v).lower()
    if not t: return ''
    if re.search(r'qualif|opportun|deal|proposal|negotiat|won|closed|sql', t): return 'Qualified Lead'
    if re.search(r'meet|call|demo|met\b|discovery|catch ?up', t): return 'Meeting'
    if re.search(r'outreach|contact|sent|connect|repl|email|messag|inmail|touch|follow', t): return 'Outreach'
    return 'Target'


LLM_HINTS = [('chatgpt', 'ChatGPT'), ('gpt', 'ChatGPT'), ('openai', 'ChatGPT'), ('claude', 'Claude'), ('gemini', 'Gemini'),
             ('perplexity', 'Perplexity'), ('copilot', 'Copilot'), ('grok', 'Grok'), ('apollo', 'Apollo'), ('sales nav', 'Sales Navigator'),
             ('salesnav', 'Sales Navigator'), ('clay', 'Clay'), ('vibe', 'Vibe Prospecting')]


def guess_llm(text):
    t = s(text).lower()
    for k, v in LLM_HINTS:
        if k in t: return v
    return ''


# =====================================================================================================================
# Read research files
# =====================================================================================================================
def read_table_rows(path):
    """Yield (sheet_name, headers, rows[list]) for every sheet/CSV that has a recognisable header row."""
    out = []
    if path.suffix.lower() in ('.csv', '.tsv', '.txt'):
        raw = path.read_bytes()
        for enc in ('utf-8-sig', 'utf-16', 'cp1258', 'latin-1'):
            try: text = raw.decode(enc); break
            except UnicodeDecodeError: continue
        delim = '\t' if path.suffix.lower() == '.tsv' or text.count('\t') > text.count(',') else ','
        if text.count(';') > text.count(delim) * 2: delim = ';'
        grids = [('', list(csv.reader(text.splitlines(), delimiter=delim)))]
    else:
        from openpyxl import load_workbook
        wb = load_workbook(path, read_only=True, data_only=True)
        grids = []
        for ws in wb.worksheets:
            if re.search(r'readme|huong dan|instruction|lists?$|pivot', norm_header(ws.title)): continue
            grids.append((ws.title, [list(r) for r in ws.iter_rows(values_only=True)]))
    for sheet, grid in grids:
        for hi, row in enumerate(grid[:15]):
            m = map_headers([s(x) for x in row])
            if 'company' in m.values() or ('full_name' in m.values() and ('email' in m.values() or 'linkedin' in m.values())):
                headers = [s(x) for x in row]
                body = [r for r in grid[hi + 1:] if any(s(x) for x in r)]
                out.append((sheet, headers, m, body))
                break
    return out


# =====================================================================================================================
# Database model
# =====================================================================================================================
ACC_COLS = ['Account key', 'Key phụ (đã gộp)', 'Company', 'Segment', 'Website', 'LinkedIn (company)', 'Country', 'Region', 'City', 'Industry', 'Sub-segment', 'Size band',
            'Employees (raw)', 'Revenue (raw)', 'Account type', 'Business line', 'Prior SmartDev history', 'Campaign / List', 'Status', 'Outcome',
            'Priority / Tier', 'Fit score (1-5)', 'Owner / PIC', '# Prospects', '# Deals', 'Deal value USD', 'Channel / Lead source', 'First touch',
            'Last touch', 'Next action', 'Why now / Signal', 'Outreach angle', 'Directory profile', 'Notes', 'History (dữ liệu khác nhau)', 'Sources',
            '# Sources', 'Data flag']
PRO_COLS = ['Prospect key', 'Account key', 'Company', 'Full name', 'Title', 'Seniority', 'Buying role', 'Email', 'Phone', 'LinkedIn', 'Segment',
            'Country', 'Industry', 'Business line', 'Status', 'Outcome', 'Meeting date', 'Last touch', 'Channel', 'Owner / PIC', 'Next action', 'Notes',
            'History (dữ liệu khác nhau)', 'Sources', 'Data flag']
DEAL_COLS = ['Account key', 'Company', 'Deal ID', 'Deal name', 'Stage (HubSpot)', 'Outcome', 'Amount USD', 'Project type', 'Service',
             'Industry (HubSpot)', 'Market', 'Lead source', 'Create date', 'Close date', 'Lost reason category', 'Lost reason detail', 'Owner',
             'Contact email', 'Source']
REVIEW_COLS = ['Loại', 'Bản ghi A (giữ lại)', 'Key A', 'Bản ghi B (gộp vào A)', 'Key B', 'Lý do gợi ý', 'Gộp? (Yes/No)', 'Ngày phát hiện', 'Trạng thái']
LOG_COLS = ['Ngày chạy', 'File', 'Nguồn (LLM/tool)', 'Số dòng đọc', 'Account mới', 'Account khớp', 'Prospect mới', 'Prospect khớp',
            'Cặp cần kiểm tra', 'Dòng bỏ qua', 'Ghi chú']
HIST_FIELDS_A = ('Country', 'Industry', 'Size band', 'Account type', 'Website', 'Employees (raw)')
TODAY = dt.date.today()


def read_sheet_table(ws):
    rows = list(ws.iter_rows(values_only=True))
    if not rows: return [], []
    hdr = [s(h) for h in rows[0]]
    out = []
    for r in rows[1:]:
        if not any(s(x) for x in r): continue
        out.append({h: (r[i] if i < len(r) else None) for i, h in enumerate(hdr) if h})
    return [h for h in hdr if h], out


class DB:
    def __init__(self, path):
        from openpyxl import load_workbook
        wb = load_workbook(path, data_only=False)
        self.path = path
        acols, A = read_sheet_table(wb['Accounts'])
        pcols, P = read_sheet_table(wb['Prospects'])
        dcols, D = read_sheet_table(wb['Deals']) if 'Deals' in wb.sheetnames else ([], [])
        self.extra_acols = [c for c in acols if c not in ACC_COLS and c != 'Account ID']
        self.extra_pcols = [c for c in pcols if c not in PRO_COLS and c not in ('Prospect ID', 'Account ID')]
        link = 'Account key' if 'Account key' in acols else 'Account ID'
        self.accounts = {}            # internal id -> dict
        self.n = 0
        old2id = {}
        for a in A:
            a = {k: v for k, v in a.items()}
            old = s(a.pop('Account ID', None)) or s(a.get('Account key'))
            iid = self._new_id()
            a['_id'] = iid; a['_oldkey'] = s(a.get('Account key')) or old
            for k in ('Notes', 'History (dữ liệu khác nhau)', 'Sources', 'Campaign / List', 'Owner / PIC', 'Channel / Lead source', 'Data flag'):
                a[k] = s(a.get(k))
            self.accounts[iid] = a
            if old: old2id[old] = iid
        self.prospects = []
        self.reindex()
        for p in P:
            p = dict(p)
            ref = s(p.pop(link if link in p else 'Account ID', None)) or s(p.get('Account key'))
            p.pop('Prospect ID', None)
            p['_acc'] = old2id.get(ref)
            if p['_acc'] is None:
                # orphan row (e.g. added by hand without key): attach by company name
                p['_acc'] = self.find_or_create({'Company': s(p.get('Company')), 'Country': s(p.get('Country'))}, 'Thêm tay trong sheet Prospects', report=None)[0]
            p['_oldkey'] = s(p.get('Prospect key'))
            for k in ('Notes', 'History (dữ liệu khác nhau)', 'Sources', 'Owner / PIC', 'Channel', 'Data flag'):
                p[k] = s(p.get(k))
            self.prospects.append(p)
        self.deals = []
        for d in D:
            d = dict(d)
            ref = s(d.pop('Account ID', None)) or s(d.get('Account key'))
            d.pop('Deal row', None)
            d['_acc'] = old2id.get(ref)
            self.deals.append(d)
        # Sources sheet
        self.sources, self.excluded = [], []
        if 'Sources' in wb.sheetnames:
            mode = None
            for r in wb['Sources'].iter_rows(values_only=True):
                r = [s(x) for x in r]
                if r[0] == 'Source' and r[1] == 'Loại': mode = 'src'; continue
                if r[0] == 'File' and r[1] == 'Lý do': mode = 'exc'; continue
                if not any(r) or r[0].startswith('Nguồn'): continue
                if mode == 'src': self.sources.append(dict(zip(['Source', 'Loại', 'Số dòng dùng', 'Độ tin cậy', 'Link', 'Ghi chú'], r[:6])))
                elif mode == 'exc': self.excluded.append((r[0], r[1]))
        self.review = read_sheet_table(wb['Cần kiểm tra'])[1] if 'Cần kiểm tra' in wb.sheetnames else []
        for r in self.review:
            for c in REVIEW_COLS: r[c] = s(r.get(c)) if c != 'Ngày phát hiện' else r.get(c)
        self.log = read_sheet_table(wb['Lịch sử gộp'])[1] if 'Lịch sử gộp' in wb.sheetnames else []
        self.readme_extra = []
        self.touched = set()
        self.reindex()

    # -------------------------------------------------------------------------------------------------------------
    def _new_id(self):
        self.n += 1
        return self.n

    def reindex(self):
        self.idx_dom, self.idx_name, self.idx_tok, self.idx_root, self.idx_alias = {}, defaultdict(list), defaultdict(set), defaultdict(set), {}
        for iid, a in self.accounts.items(): self._index_acc(a)
        self.idx_li, self.idx_email, self.idx_pname = {}, {}, {}
        for p in self.prospects: self._index_pro(p)

    def _index_acc(self, a):
        d = host(a.get('Website'))
        if d: self.idx_dom.setdefault(d, a['_id'])
        r = root_domain(a.get('Website'))
        if r: self.idx_root[r].add(a['_id'])
        nn = name_norm(a.get('Company'))
        if nn and a['_id'] not in self.idx_name[nn]: self.idx_name[nn].append(a['_id'])
        toks = name_tokens(a.get('Company'))
        if toks: self.idx_tok[toks[0]].add(a['_id'])
        for al in s(a.get('Key phụ (đã gộp)')).split(';'):
            al = al.strip()
            if not al: continue
            if '|' in al: self.idx_alias[al] = a['_id']
            else: self.idx_dom.setdefault(al, a['_id'])

    def _index_pro(self, p):
        li = li_key(p.get('LinkedIn'))
        if li: self.idx_li.setdefault(li, p)
        e = s(p.get('Email')).lower()
        if '@' in e: self.idx_email.setdefault(e, p)
        pn = person_norm(p.get('Full name'))
        if pn: self.idx_pname.setdefault((p['_acc'], pn), p)

    # -------------------------------------------------------------------------------------------------------------
    def match_account(self, rec):
        """Return (id, how) or (None, None)."""
        d = host(rec.get('Website')) or host(rec.get('_email'))
        if d and d in self.idx_dom: return self.idx_dom[d], 'domain'
        if d and d.startswith('mail.') and d[5:] in self.idx_dom: return self.idx_dom[d[5:]], 'domain'
        nn = name_norm(rec.get('Company'))
        cands = self.idx_name.get(nn, []) if nn else []
        cc = country_code(rec.get('Country'))
        for al in (f'{nn}|{cc or "?"}',) + tuple(k for k in self.idx_alias if not cc and k.startswith(nn + '|')):
            if nn and al in self.idx_alias and self.idx_alias[al] in self.accounts: return self.idx_alias[al], 'key phụ'
        best = None
        for iid in cands:
            a = self.accounts[iid]
            ad = host(a.get('Website'))
            if d and ad and root_domain(ad) != root_domain(d): continue                      # same name, different domain = different company
            ac = country_code(a.get('Country'))
            if not cc or not ac or ac == cc:
                if best is None or (ac == cc and cc): best = iid
        if best is not None: return best, 'tên + country'
        return None, None

    GENERIC = {'bank', 'global', 'digital', 'international', 'asia', 'first', 'national', 'central', 'united', 'new', 'open', 'data', 'cloud',
               'smart', 'tech', 'money', 'capital', 'link', 'one', 'pay', 'solutions', 'services', 'consulting', 'partners', 'energy', 'green',
               'my', 'go', 'we', 'next', 'alpha', 'reach', 'square', 'beam', 'ledger', 'liberty', 'instant', 'independent', 'atlas', 'origin', 'crypto', 'micro', 'super', 'ignition'}

    def similar_accounts(self, iid, limit=3):
        a = self.accounts[iid]
        toks = name_tokens(a.get('Company'))
        nn = ''.join(toks)
        if len(nn) < 3: return []
        cands = set()
        for t in toks[:1]: cands |= self.idx_tok.get(t, set())
        cands |= set(self.idx_name.get(nn, []))
        ra = root_domain(a.get('Website'))
        if ra: cands |= self.idx_root.get(ra, set())
        ca = country_code(a.get('Country'))
        out = []
        for j in cands:
            if j == iid or j not in self.accounts: continue
            b = self.accounts[j]
            bt = name_tokens(b.get('Company')); bn = ''.join(bt)
            if not bn: continue
            ha, hb = host(a.get('Website')), host(b.get('Website'))
            rb = root_domain(b.get('Website'))
            cb = country_code(b.get('Country'))
            same_c = not ca or not cb or ca == cb
            why = ''
            if ra and rb and ra == rb and ha != hb:
                why = f'Cùng domain gốc {ra} (có thể là công ty con)'
            elif bn == nn:
                if not same_c: why = f'Cùng tên, khác country ({a.get("Country") or "?"} / {b.get("Country") or "?"})'
                elif ra and rb and ra != rb: why = f'Cùng tên, khác website ({ra} / {rb})'
            elif same_c:
                short, long_ = (toks, bt) if len(nn) <= len(bn) else (bt, toks)
                sj = ''.join(short)
                if long_[:len(short)] == short and (len(short) >= 2 or (len(sj) >= 5 and sj not in self.GENERIC)):
                    why = 'Tên này là phần đầu của tên kia'
                elif min(len(nn), len(bn)) >= 6 and difflib.SequenceMatcher(None, nn, bn).ratio() >= 0.9:
                    why = 'Tên gần giống (có thể sai chính tả)'
            if why: out.append((j, why))
        return out[:limit]

    def find_or_create(self, rec, src, report):
        iid, how = self.match_account(rec)
        if iid is not None:
            if report is not None: report['acc_match'] += 1
            return iid, False
        iid = self._new_id()
        a = {c: '' for c in ACC_COLS}
        a.update({'_id': iid, '_oldkey': '', 'Company': s(rec.get('Company')), 'Status': 'Target', 'Outcome': '', 'Business line': '',
                  '# Deals': 0})
        self.accounts[iid] = a
        self._index_acc(a)
        if report is not None: report['acc_new'] += 1
        return iid, True

    # -------------------------------------------------------------------------------------------------------------
    def add_hist(self, rec, field, old, new, src):
        h = f'{field}: "{new}" ({src}) khác với "{old}"'
        if h not in rec['History (dữ liệu khác nhau)']:
            rec['History (dữ liệu khác nhau)'] = (rec['History (dữ liệu khác nhau)'] + '\n' + h).strip()

    def add_note(self, rec, src, text):
        text = s(text)
        if not text: return
        n = f'[{src}] {text}'
        if n not in rec['Notes']: rec['Notes'] = (rec['Notes'] + '\n' + n).strip()

    def add_list(self, rec, field, val, sep='; '):
        val = s(val)
        if not val: return
        cur = [x.strip() for x in s(rec.get(field)).split(sep.strip()) if x.strip()]
        if val not in cur: rec[field] = sep.join(cur + [val])

    def upsert_account(self, rec, src, report):
        iid, new = self.find_or_create(rec, src, report)
        a = self.accounts[iid]
        self.touched.add(iid)
        for fld in ('Website', 'LinkedIn (company)', 'Country', 'City', 'Industry', 'Sub-segment', 'Size band', 'Employees (raw)', 'Revenue (raw)',
                    'Account type', 'Business line', 'Priority / Tier', 'Fit score (1-5)', 'Next action', 'Why now / Signal', 'Outreach angle'):
            val = s(rec.get(fld))
            if fld == 'Website': val = root_domain(val) or val
            if not val: continue
            cur = s(a.get(fld))
            if not cur:
                a[fld] = val
                if fld == 'Website': self._index_acc(a)
            elif cur.lower() != val.lower():
                if fld in HIST_FIELDS_A: self.add_hist(a, fld, cur, val, src)
                elif fld in ('Why now / Signal', 'Outreach angle', 'Next action'): self.add_note(a, src, f'{fld}: {val}')
        st = rec.get('Status') or 'Target'
        if STATUS_RANK.get(st, 0) > STATUS_RANK.get(s(a.get('Status')), 0) or not s(a.get('Status')): a['Status'] = st
        self.add_list(a, 'Owner / PIC', rec.get('Owner / PIC'))
        self.add_list(a, 'Sources', src)
        self.add_note(a, src, rec.get('Notes'))
        if new:
            for j, why in self.similar_accounts(iid):
                self.add_review('Account', j, iid, why, report)
        return iid

    def upsert_prospect(self, iid, rec, src, report):
        name = s(rec.get('Full name'))
        li, email = li_key(rec.get('LinkedIn')), s(rec.get('Email')).lower()
        if not (name or li or '@' in email): return
        p = None
        if li: p = self.idx_li.get(li)
        if p is None and '@' in email: p = self.idx_email.get(email)
        if p is None and name:
            q = self.idx_pname.get((iid, person_norm(name)))
            if q is not None:
                qli, qe = li_key(q.get('LinkedIn')), s(q.get('Email')).lower()
                if (li and qli and li != qli) or ('@' in email and '@' in qe and email != qe):
                    newp = self._create_prospect(iid, rec, report)
                    self.add_review('Prospect', q, newp, 'Cùng tên, cùng công ty nhưng LinkedIn/email khác', report)
                    p = newp
                else:
                    p = q
        if p is None:
            p = self._create_prospect(iid, rec, report)
        else:
            if p.get('_new_this_run') is None: report['pro_match'] += 1
        for fld in ('Full name', 'Title', 'Email', 'Phone', 'LinkedIn', 'Buying role', 'Next action'):
            val = s(rec.get(fld))
            if fld == 'Email': val = val.lower()
            if not val: continue
            cur = s(p.get(fld))
            if not cur:
                p[fld] = val
            elif cur.lower() != val.lower() and fld in ('Title', 'Email', 'LinkedIn', 'Phone'):
                if fld == 'LinkedIn' and li_key(cur) == li_key(val): continue
                self.add_hist(p, fld, cur, val, src)
        if p['_acc'] != iid:
            other = self.accounts[iid]['Company']
            self.add_hist(p, 'Company', self.accounts[p['_acc']]['Company'], other, src)
        st = rec.get('Status') or 'Target'
        if STATUS_RANK.get(st, 0) > STATUS_RANK.get(s(p.get('Status')), 0) or not s(p.get('Status')): p['Status'] = st
        self.add_list(p, 'Owner / PIC', rec.get('Owner / PIC'))
        self.add_list(p, 'Sources', src)
        self.add_note(p, src, rec.get('_pnotes'))
        self._index_pro(p)

    def _create_prospect(self, iid, rec, report):
        p = {c: '' for c in PRO_COLS}
        p.update({'_acc': iid, '_oldkey': '', 'Status': 'Target', '_new_this_run': True})
        self.prospects.append(p)
        report['pro_new'] += 1
        return p

    # -------------------------------------------------------------------------------------------------------------
    def add_review(self, kind, a, b, why, report):
        if kind == 'Account':
            A, B = self.accounts[a], self.accounts[b]
            desc = lambda x: f'{x["Company"]} · {x.get("Country") or "?"} · {x.get("Website") or "no web"} · {x.get("Status")}'
            ka, kb = ('@acc', a), ('@acc', b)
        else:
            A, B = a, b
            desc = lambda x: f'{x.get("Full name")} · {self.accounts[x["_acc"]]["Company"]} · {x.get("LinkedIn") or x.get("Email") or "-"}'
            ka, kb = ('@pro', a), ('@pro', b)
        row = {'Loại': kind, 'Bản ghi A (giữ lại)': '', 'Key A': ka, 'Bản ghi B (gộp vào A)': '', 'Key B': kb, 'Lý do gợi ý': why,
               'Gộp? (Yes/No)': '', 'Ngày phát hiện': TODAY, 'Trạng thái': 'Chờ bạn chọn', '_desc': (desc(A), desc(B))}
        self.review.append(row)
        if report is not None: report['review'] += 1

    def apply_review_answers(self):
        """Apply Yes/No answers from the previous run. Returns counts."""
        key2acc = {a['_oldkey']: iid for iid, a in self.accounts.items() if a['_oldkey']}
        key2pro = {p['_oldkey']: p for p in self.prospects if p['_oldkey']}
        done = Counter()
        for r in self.review:
            ans = s(r.get('Gộp? (Yes/No)')).lower()
            if r.get('Trạng thái', '').startswith(('Đã gộp', 'Giữ riêng', 'Không tìm thấy')): continue
            if ans in ('no', 'n', 'khong', 'không', 'ko'):
                r['Trạng thái'] = f'Giữ riêng ({TODAY:%d/%m/%Y})'; done['no'] += 1; continue
            if ans not in ('yes', 'y', 'co', 'có', 'ok', 'x'): continue
            if r['Loại'] not in ('Account', 'Prospect'): continue
            if r['Loại'] == 'Account':
                ia, ib = key2acc.get(s(r['Key A'])), key2acc.get(s(r['Key B']))
                if ia is None or ib is None or ia == ib or ia not in self.accounts or ib not in self.accounts:
                    r['Trạng thái'] = 'Không tìm thấy key (có thể đã đổi), kiểm tra tay'; continue
                self.merge_accounts(ia, ib, 'Bạn chọn gộp ở sheet Cần kiểm tra')
            else:
                pa, pb = key2pro.get(s(r['Key A'])), key2pro.get(s(r['Key B']))
                if pa is None or pb is None or pa is pb:
                    r['Trạng thái'] = 'Không tìm thấy key (có thể đã đổi), kiểm tra tay'; continue
                self.merge_prospects(pa, pb, 'Bạn chọn gộp ở sheet Cần kiểm tra')
            r['Trạng thái'] = f'Đã gộp ({TODAY:%d/%m/%Y})'; done['yes'] += 1
        return done

    def merge_accounts(self, ia, ib, why):
        A, B = self.accounts[ia], self.accounts.pop(ib)
        src = f'Gộp từ "{B["Company"]}"'
        for k, v in B.items():
            if k.startswith('_') or k in ('Key phụ (đã gộp)', 'Account key'): continue
            v2 = s(v)
            if not v2: continue
            cur = s(A.get(k))
            if k in ('Notes', 'History (dữ liệu khác nhau)'):
                for line in v2.split('\n'):
                    if line not in cur: cur = (cur + '\n' + line).strip()
                A[k] = cur
            elif k in ('Sources', 'Campaign / List', 'Owner / PIC', 'Channel / Lead source'):
                for x in v2.split(';'): self.add_list(A, k, x.strip())
            elif k == 'Status':
                if STATUS_RANK.get(v2, 0) > STATUS_RANK.get(cur, 0): A[k] = v2
            elif k in ('# Deals',):
                A[k] = num(A.get(k)) + num(B.get(k))
            elif k == 'Deal value USD':
                A[k] = (num(A.get(k)) + num(B.get(k))) or None
            elif k in ('First touch',):
                if todate(v) and (not todate(A.get(k)) or todate(v) < todate(A.get(k))): A[k] = todate(v)
            elif k in ('Last touch',):
                if todate(v) and (not todate(A.get(k)) or todate(v) > todate(A.get(k))): A[k] = todate(v)
            elif not cur:
                A[k] = v
            elif cur.lower() != v2.lower() and k in HIST_FIELDS_A + ('Company',):
                self.add_hist(A, k, cur, v2, src)
        self.add_note(A, 'Gộp', f'{why}: đã gộp "{B["Company"]}" (key cũ {B["_oldkey"] or "mới"}) vào account này.')
        for al in [account_key(B)] + s(B.get('Key phụ (đã gộp)')).split(';'):
            al = al.strip()
            if al and al != account_key(A): self.add_list(A, 'Key phụ (đã gộp)', al)
        for p in self.prospects:
            if p['_acc'] == ib: p['_acc'] = ia
        for d in self.deals:
            if d['_acc'] == ib: d['_acc'] = ia
        self.touched.discard(ib); self.touched.add(ia)
        self.reindex()

    def merge_prospects(self, pa, pb, why):
        for k, v in pb.items():
            if k.startswith('_'): continue
            v2 = s(v)
            if not v2: continue
            cur = s(pa.get(k))
            if k in ('Notes', 'History (dữ liệu khác nhau)'):
                for line in v2.split('\n'):
                    if line not in cur: cur = (cur + '\n' + line).strip()
                pa[k] = cur
            elif k in ('Sources', 'Owner / PIC', 'Channel'):
                for x in v2.split(';'): self.add_list(pa, k, x.strip())
            elif k == 'Status':
                if STATUS_RANK.get(v2, 0) > STATUS_RANK.get(cur, 0): pa[k] = v2
            elif not cur:
                pa[k] = v
            elif cur.lower() != v2.lower() and k in ('Title', 'Email', 'LinkedIn', 'Phone'):
                self.add_hist(pa, k, cur, v2, 'Gộp')
        self.add_note(pa, 'Gộp', f'{why}: đã gộp bản ghi "{pb.get("Full name")}" ({pb.get("LinkedIn") or pb.get("Email") or "-"}).')
        self.prospects = [p for p in self.prospects if p is not pb]
        self.reindex()

    # -------------------------------------------------------------------------------------------------------------
    def finalize(self):
        """Compute natural keys, auto-merge exact key collisions, recompute derived columns."""
        # accounts: key collisions = same company by rule -> merge
        merged = 0
        while True:
            seen, clash = {}, None
            for iid, a in self.accounts.items():
                k = account_key(a)
                if k in seen: clash = (seen[k], iid); break
                seen[k] = iid
            if not clash: break
            self.merge_accounts(clash[0], clash[1], 'Tự gộp vì trùng key')
            merged += 1
        for iid, a in self.accounts.items(): a['Account key'] = account_key(a)
        # prospects: compute key, merge exact collisions
        pmerged = 0
        while True:
            seen, clash = {}, None
            for p in self.prospects:
                k = prospect_key(p, self.accounts[p['_acc']]['Account key'])
                if k in seen: clash = (seen[k], p); break
                seen[k] = p
            if not clash: break
            self.merge_prospects(clash[0], clash[1], 'Tự gộp vì trùng key')
            pmerged += 1
        pcount = Counter(p['_acc'] for p in self.prospects)
        pstat = defaultdict(int)
        for p in self.prospects:
            pstat[p['_acc']] = max(pstat[p['_acc']], STATUS_RANK.get(s(p.get('Status')), 0))
        inv = {v: k for k, v in STATUS_RANK.items()}
        for iid, a in self.accounts.items():
            if not s(a.get('Country')) and a.get('Website'): a['Country'] = country_from_domain(a['Website'])
            if s(a.get('Country')): a['Country'] = country_norm(a['Country']) or a['Country']
            if not s(a.get('Business line')): a['Business line'] = 'GEM'
            if not s(a.get('Account type')): a['Account type'] = 'Direct client'
            if not s(a.get('Status')): a['Status'] = 'Target'
            if pstat.get(iid, 0) > STATUS_RANK.get(a['Status'], 0): a['Status'] = inv[pstat[iid]]
            seg = s(a.get('Segment'))
            if iid in self.touched or not seg or seg.startswith('Chưa phân loại') or seg.endswith(' ?'): a['Segment'] = segment(a)
            if iid in self.touched or not s(a.get('Region')): a['Region'] = region(s(a.get('Country')))
            if not s(a.get('Outcome')): a['Outcome'] = 'Open' if a['Status'] != 'Target' else 'Not started'
            elif a['Outcome'] == 'Not started' and a['Status'] != 'Target': a['Outcome'] = 'Open'
            a['# Prospects'] = pcount.get(iid, 0)
            a['# Sources'] = len([x for x in s(a.get('Sources')).split(';') if x.strip()])
            if s(a.get('History (dữ liệu khác nhau)')) and 'Dữ liệu khác nhau' not in s(a.get('Data flag')):
                a['Data flag'] = '; '.join(x for x in [s(a.get('Data flag')), 'Dữ liệu khác nhau giữa nguồn'] if x)
        for p in self.prospects:
            a = self.accounts[p['_acc']]
            p['Account key'] = a['Account key']
            p['Prospect key'] = prospect_key(p, a['Account key'])
            for k in ('Company', 'Segment', 'Country', 'Industry', 'Business line'): p[k] = a.get(k, '')
            if not s(p.get('Seniority')): p['Seniority'] = seniority(p.get('Title'))
            if not s(p.get('Status')): p['Status'] = 'Target'
            if not s(p.get('Outcome')): p['Outcome'] = 'Open' if p['Status'] != 'Target' else 'Not started'
            if s(p.get('History (dữ liệu khác nhau)')) and 'Dữ liệu khác nhau' not in s(p.get('Data flag')):
                p['Data flag'] = '; '.join(x for x in [s(p.get('Data flag')), 'Dữ liệu khác nhau giữa nguồn'] if x)
        for d in self.deals:
            if d['_acc'] in self.accounts:
                d['Account key'] = self.accounts[d['_acc']]['Account key']; d['Company'] = self.accounts[d['_acc']]['Company']
        # review rows: resolve internal refs to keys + descriptions
        rows = []
        for r in self.review:
            if isinstance(r.get('Key A'), tuple):
                kind, x = r['Key A']; _, y = r['Key B']
                if kind == '@acc':
                    if x not in self.accounts or y not in self.accounts: continue
                    r['Key A'], r['Key B'] = self.accounts[x]['Account key'], self.accounts[y]['Account key']
                else:
                    if not any(p is x for p in self.prospects) or not any(p is y for p in self.prospects): continue
                    r['Key A'], r['Key B'] = x['Prospect key'], y['Prospect key']
                r['Bản ghi A (giữ lại)'], r['Bản ghi B (gộp vào A)'] = r.pop('_desc')
                if r['Key A'] == r['Key B']: continue
            rows.append(r)
        # de-duplicate review pairs (keep the earliest, which carries the user's answer)
        seen, uniq = set(), []
        for r in rows:
            k = (r['Loại'], tuple(sorted((s(r['Key A']), s(r['Key B'])))), '' if r['Loại'] in ('Account', 'Prospect') else s(r.get('Bản ghi A (giữ lại)')))
            if k in seen: continue
            seen.add(k); uniq.append(r)
        self.review = uniq
        return merged, pmerged

    def scan_existing(self, cap=400):
        """One-off: list near-duplicate accounts already in the database."""
        seen, n = set(), 0
        for iid in sorted(self.accounts):
            for j, why in self.similar_accounts(iid):
                pair = tuple(sorted((iid, j)))
                if pair in seen: continue
                seen.add(pair)
                a, b = self.accounts[pair[0]], self.accounts[pair[1]]
                keep, drop = (pair[0], pair[1]) if (a.get('# Sources') or 0) >= (b.get('# Sources') or 0) else (pair[1], pair[0])
                self.add_review('Account', keep, drop, why, None)
                n += 1
                if n >= cap: return n
        return n


# =====================================================================================================================
# Ingest one research file
# =====================================================================================================================
def ingest_file(db, path, report):
    tables = read_table_rows(path)
    if not tables:
        report['note'] = 'Không tìm thấy dòng tiêu đề có cột tên công ty (Company) hoặc tên người + email/LinkedIn.'
        return
    file_llm = guess_llm(path.name)
    mdate = dt.date.fromtimestamp(path.stat().st_mtime)
    llms = Counter()
    for sheet, headers, m, body in tables:
        for row in body:
            for i, k in m.items():
                if k == 'source' and i < len(row) and guess_llm(row[i]): llms[guess_llm(row[i])] += 1
    llm = file_llm or (llms.most_common(1)[0][0] if llms else '')
    report['llm'] = llm
    label = f'Inbox › {path.name}' + (f' ({llm}, {mdate:%d/%m/%Y})' if llm else f' ({mdate:%d/%m/%Y})')
    known = set(ALIASES)
    for sheet, headers, m, body in tables:
        src = label + (f' › {sheet}' if sheet and len(tables) > 1 else '')
        person_cols = set(m.values()) & {'full_name', 'first_name', 'last_name', 'title', 'email', 'linkedin'}
        for row in body:
            report['rows'] += 1
            v = {}
            extra = []
            for i, h in enumerate(headers):
                val = s(row[i]) if i < len(row) else ''
                if not val: continue
                k = m.get(i)
                if k: v[k] = val
                elif h and not re.match(r'^(#|no\.?|stt|unnamed.*|column\d*)$', norm_header(h) or '#'):
                    extra.append(f'{h}: {val[:300]}')
            li = v.get('linkedin', '')
            if '/company/' in li.lower() or '/school/' in li.lower():
                v.setdefault('company_linkedin', li); v.pop('linkedin', None)
            full = v.get('full_name') or ' '.join(x for x in (v.get('first_name'), v.get('last_name')) if x)
            company = v.get('company', '')
            email = v.get('email', '')
            if not company:
                d = root_domain(email) or root_domain(v.get('website'))
                if d: company = d
            if not company:
                report['skipped'] += 1
                desc = ' · '.join(x for x in (full, email, li, v.get('title', '')) if x) or str([s(x) for x in row][:6])
                db.review.append({'Loại': 'Thiếu thông tin', 'Bản ghi A (giữ lại)': desc, 'Key A': '', 'Bản ghi B (gộp vào A)': '', 'Key B': '',
                                  'Lý do gợi ý': f'Dòng trong {path.name} không có tên công ty, chưa gộp. Thêm tay nếu cần.',
                                  'Gộp? (Yes/No)': '', 'Ngày phát hiện': TODAY, 'Trạng thái': 'Chưa gộp'})
                continue
            ind_raw = v.get('industry', '')
            seg_raw = v.get('segment', '')
            status = map_status(v.get('status'))
            bl = 'ESG' if re.search(r'\besg\b', (seg_raw + ' ' + v.get('business_line', '')).lower()) else (v.get('business_line', '').upper() if v.get('business_line', '').upper() in ('GEM', 'ESG') else '')
            acc = {
                'Company': company, 'Website': v.get('website') or (email if root_domain(email) else ''), '_email': email,
                'LinkedIn (company)': v.get('company_linkedin', ''), 'Country': country_norm(v.get('country')),
                'City': v.get('city', ''), 'Industry': industry_norm(ind_raw, seg_raw) if (ind_raw or seg_raw) else '',
                'Sub-segment': ' / '.join(x for x in (ind_raw, seg_raw) if x)[:150], 'Employees (raw)': v.get('employees', ''),
                'Size band': size_band(v.get('employees')), 'Revenue (raw)': v.get('revenue', ''), 'Account type': v.get('account_type', '') if v.get('account_type', '') in ('Direct client', 'Partner (Consultancy/SI)', 'Partner', 'Advisor') else '',
                'Business line': bl, 'Priority / Tier': v.get('priority', ''), 'Fit score (1-5)': v.get('fit', ''),
                'Why now / Signal': v.get('signal', ''), 'Outreach angle': v.get('angle', ''), 'Next action': v.get('next', ''),
                'Owner / PIC': v.get('owner', ''), 'Status': status or 'Target',
            }
            has_person = bool(full or li or email and not person_cols <= {'email'})
            notes = v.get('notes', '')
            if v.get('account_type') and not acc['Account type']: extra.append(f'Type: {v["account_type"]}')
            if v.get('location') and v.get('country'): extra.append(f'Location: {v["location"]}')
            if has_person and person_cols:
                acc['Notes'] = ''
                pnotes = '; '.join(x for x in [notes] + extra if x)
            else:
                acc['Notes'] = '; '.join(x for x in [notes] + extra if x)
                pnotes = ''
            iid = db.upsert_account(acc, src, report)
            if has_person and person_cols:
                db.upsert_prospect(iid, {'Full name': full, 'Title': v.get('title', ''), 'Email': email, 'Phone': v.get('phone', ''),
                                         'LinkedIn': li, 'Status': status or 'Target', 'Owner / PIC': v.get('owner', ''), '_pnotes': pnotes},
                                   src, report)
    db.sources.append({'Source': label, 'Loại': f'File research ({path.suffix.lstrip(".").upper()})', 'Số dòng dùng': report['rows'] - report['skipped'],
                       'Độ tin cậy': f'Research {llm}' if llm else 'Research (chưa rõ LLM/tool)', 'Link': f'Inbox/Da xu ly/{path.name}',
                       'Ghi chú': f'Gộp tự động {TODAY:%d/%m/%Y} bằng tools/gtm_merge.py'})


# =====================================================================================================================
# Write workbook
# =====================================================================================================================
def write_workbook(db, out, n_sources_hint=None):
    from openpyxl import Workbook
    from openpyxl.styles import Font, PatternFill, Alignment
    from openpyxl.worksheet.table import Table, TableStyleInfo
    from openpyxl.worksheet.datavalidation import DataValidation
    from openpyxl.utils import get_column_letter

    wb = Workbook()
    HDR = PatternFill('solid', fgColor='1F3864'); HF = Font(bold=True, color='FFFFFF')
    TITLE = Font(bold=True, size=14, color='1F3864'); B = Font(bold=True)
    WRAP = Alignment(wrap_text=True, vertical='top')
    STATUS_FILL = {'Target': 'EDEDED', 'Outreach': 'DDEBF7', 'Meeting': 'FFF2CC', 'Qualified Lead': 'E2EFDA'}
    LISTS = {
        'Status': ['Target', 'Outreach', 'Meeting', 'Qualified Lead'],
        'Outcome': ['Not started', 'Open', 'On hold', 'Lost', 'Won', 'Disqualified'],
        'Account type': ['Direct client', 'Partner (Consultancy/SI)', 'Partner', 'Advisor'],
        'Business line': ['GEM', 'ESG'],
        'Size band': ['1-10', '11-50', '51-200', '201-500', '501-1000', '1000+'],
        'Region': ['ANZ', 'SEA', 'North Asia', 'South Asia', 'Central Asia', 'Middle East', 'Europe', 'Americas', 'Africa', 'Other'],
        'Seniority': ['C-level / Founder', 'VP / Director / Head', 'Manager / Lead', 'Individual contributor'],
        'Gộp? (Yes/No)': ['Yes', 'No'],
    }

    def cellval(v):
        if isinstance(v, str) and v[:1] in ('=', '+', '-', '@') and not re.match(r'^-?\d', v): return "'" + v   # never let text run as a formula
        return v

    def write_table(ws, rows, cols, name, widths, wrap_cols=(), date_cols=(), money_cols=()):
        ws.append(cols)
        for r in rows: ws.append([cellval(r.get(c)) for c in cols])
        n = max(len(rows) + 1, 2)
        if not rows: ws.append([''] * len(cols))
        t = Table(displayName=name, ref=f'A1:{get_column_letter(len(cols))}{n}')
        t.tableStyleInfo = TableStyleInfo(name='TableStyleMedium2', showRowStripes=True)
        ws.add_table(t)
        ws.freeze_panes = 'C2'
        for i, c in enumerate(cols, 1):
            L = get_column_letter(i)
            ws.column_dimensions[L].width = widths.get(c, 16)
            cell = ws.cell(row=1, column=i); cell.font = HF; cell.fill = HDR; cell.alignment = Alignment(wrap_text=True, vertical='center')
            if c in date_cols:
                for rr in range(2, n + 1): ws.cell(row=rr, column=i).number_format = 'yyyy-mm-dd'
            if c in money_cols:
                for rr in range(2, n + 1): ws.cell(row=rr, column=i).number_format = '#,##0'
            if c in wrap_cols:
                for rr in range(2, n + 1): ws.cell(row=rr, column=i).alignment = Alignment(wrap_text=False, vertical='top')
            if c == 'Status':
                for rr in range(2, n + 1):
                    v = ws.cell(row=rr, column=i).value
                    if v in STATUS_FILL: ws.cell(row=rr, column=i).fill = PatternFill('solid', fgColor=STATUS_FILL[v])
            if c in LISTS:
                j = list(LISTS).index(c) + 1
                dv = DataValidation(type='list', formula1=f'=Lists!${get_column_letter(j)}$2:${get_column_letter(j)}${len(LISTS[c]) + 1}', allow_blank=True)
                dv.showErrorMessage = False
                ws.add_data_validation(dv); dv.add(f'{L}2:{L}{n + 500}')
        ws.row_dimensions[1].height = 32

    A = sorted(db.accounts.values(), key=lambda a: (-STATUS_RANK.get(s(a.get('Status')), 0), s(a.get('Company')).lower()))
    order = {a['_id']: i for i, a in enumerate(A)}
    P = sorted(db.prospects, key=lambda p: (order.get(p['_acc'], 0), -STATUS_RANK.get(s(p.get('Status')), 0), s(p.get('Full name')).lower()))
    D = sorted([d for d in db.deals if d['_acc'] in db.accounts], key=lambda d: (order.get(d['_acc'], 0), s(d.get('Create date'))))
    for a in A:
        for c in ('First touch', 'Last touch'): a[c] = todate(a.get(c)) or None
    for p in P:
        for c in ('Meeting date', 'Last touch'): p[c] = todate(p.get(c)) or None
    for d in D:
        for c in ('Create date', 'Close date'): d[c] = todate(d.get(c)) or None
    acols = ACC_COLS + db.extra_acols
    pcols = PRO_COLS + db.extra_pcols

    # README
    ws = wb.active; ws.title = 'README'
    pending = sum(1 for r in db.review if r.get('Trạng thái') == 'Chờ bạn chọn')
    lines = [
        ('GTM Prospect & Account Database', TITLE),
        (f'Cập nhật {TODAY:%d/%m/%Y}: {len(A)} accounts, {len(P)} prospects, {len(D)} deals. Sheet "Cần kiểm tra" có {pending} cặp đang chờ bạn chọn Yes/No.', None),
        ('', None),
        ('THÊM DATA MỚI (quy trình Inbox)', B),
        ('1. Thả file research (.xlsx hoặc .csv, từ ChatGPT, Claude, Gemini, Apollo...) vào folder "Inbox" cạnh file này. Không cần đặt ID, không cần đúng tên cột.', None),
        ('2. Tối thiểu cần cột tên công ty. Có thêm tên người, website, LinkedIn, email, country thì gộp chính xác hơn. Mẫu cột: tools/Mau_research.csv.', None),
        ('3. Đóng file Excel này, rồi nhắn Claude "gộp Inbox" (hoặc double-click tools/Gop_Inbox.command trên Mac).', None),
        ('4. File đã gộp được chuyển sang Inbox/Da xu ly. Bản sao file database trước khi gộp nằm trong folder Backup.', None),
        ('5. Mở sheet "Cần kiểm tra": cột "Gộp? (Yes/No)" chọn Yes nếu 2 dòng là một công ty/một người, No nếu khác nhau. Lần gộp sau script sẽ xử lý.', None),
        ('', None),
        ('KEY (tự sinh từ dữ liệu, không ai phải đặt tay)', B),
        ('• Account key = root domain website, ví dụ fiserv.com. Nếu chưa có website: tên công ty đã chuẩn hoá + mã nước, ví dụ fiserv|us. Khi có website, key tự đổi sang domain.', None),
        ('• Prospect key = li:<phần sau linkedin.com/in/>. Nếu chưa có LinkedIn thì dùng email. Nếu chưa có nữa thì tên người@account key.', None),
        ('• Khi bạn chọn gộp 2 account, key của dòng bị gộp được giữ ở cột "Key phụ (đã gộp)", nên lần sau gặp lại tên/website đó script vẫn nhận ra.', None),
        ('• Prospects và Deals nối về Accounts qua cột Account key. Sau này người đó có thêm LinkedIn/email thì dòng cũ được bổ sung, không tạo dòng mới.', None),
        ('• Thứ tự so khớp công ty: domain → tên chuẩn hoá (bỏ Pty Ltd, JSC, dấu, viết hoa) + country. Người: LinkedIn → email → tên + công ty.', None),
        ('• Tên na ná (Fiserv vs Fiserv Australia, cùng tên khác nước, sai chính tả) không tự gộp mà đưa vào "Cần kiểm tra".', None),
        ('', None),
        ('STATUS', B),
        ('• Target: chưa liên hệ · Outreach: đã nhắn/email · Meeting: đã hẹn/gặp · Qualified Lead: đã thành opportunity/deal.', None),
        ('• Status của account = status cao nhất của account và các prospect. Outcome tách riêng: Not started, Open, On hold, Lost, Won, Disqualified.', None),
        ('• Cột Status trong file research được hiểu theo từ khoá (meeting/call → Meeting, qualified/deal/proposal → Qualified Lead, contacted/sent → Outreach). Không có thì là Target.', None),
        ('', None),
        ('DỮ LIỆU KHÁC NHAU', B),
        ('• Giá trị có sẵn được giữ; giá trị khác từ nguồn mới ghi vào cột "History (dữ liệu khác nhau)" kèm tên nguồn. Ghi chú gốc nằm ở Notes với nhãn [nguồn].', None),
        ('• Cột Sources ghi file + LLM/tool + ngày của từng nguồn. Sheet "Lịch sử gộp" ghi mỗi lần chạy. Sheet Sources liệt kê mọi nguồn.', None),
        ('• Bạn sửa tay trực tiếp trong các sheet được. Lần gộp sau giữ nguyên chỉnh sửa của bạn (script chỉ điền ô trống và thêm ghi chú).', None),
        ('', None),
        ('LỌC / PIVOT', B),
        ('• Mỗi sheet là Excel Table: bấm mũi tên ở tiêu đề để lọc theo Segment, Country, Industry, Size band, Status... Hoặc Insert > PivotTable.', None),
        ('• Segment = ngành + mã nước (ví dụ ESG SG, Fintech AU, IT Consulting/SI SG). Business line: GEM / ESG. SmartDev: cột "Prior SmartDev history" + ghi chú [SmartDev].', None),
    ]
    for i, (txt, font) in enumerate(lines, 1):
        c = ws.cell(row=i, column=1, value=txt)
        if font: c.font = font
        c.alignment = Alignment(wrap_text=True, vertical='top')
    ws.column_dimensions['A'].width = 150

    wl = wb.create_sheet('Lists')
    for j, (k, vals) in enumerate(LISTS.items(), 1):
        wl.cell(row=1, column=j, value=k).font = B
        for i, v in enumerate(vals, 2): wl.cell(row=i, column=j, value=v)
        wl.column_dimensions[get_column_letter(j)].width = 24

    write_table(wb.create_sheet('Accounts'), A, acols, 'tblAccounts',
                {'Account key': 22, 'Key phụ (đã gộp)': 18, 'Company': 30, 'Segment': 20, 'Directory profile': 25, 'Website': 22, 'LinkedIn (company)': 22, 'Country': 13, 'Region': 10,
                 'City': 16, 'Industry': 22, 'Sub-segment': 22, 'Size band': 11, 'Employees (raw)': 14, 'Revenue (raw)': 14, 'Account type': 20,
                 'Business line': 11, 'Prior SmartDev history': 10, 'Campaign / List': 24, 'Status': 14, 'Outcome': 12, 'Priority / Tier': 20,
                 'Fit score (1-5)': 9, 'Owner / PIC': 16, '# Prospects': 9, '# Deals': 8, 'Deal value USD': 12, 'Channel / Lead source': 18,
                 'First touch': 11, 'Last touch': 11, 'Next action': 30, 'Why now / Signal': 40, 'Outreach angle': 35, 'Notes': 60,
                 'History (dữ liệu khác nhau)': 40, 'Sources': 40, '# Sources': 8, 'Data flag': 28},
                wrap_cols=('Notes', 'History (dữ liệu khác nhau)'), date_cols=('First touch', 'Last touch'), money_cols=('Deal value USD',))
    write_table(wb.create_sheet('Prospects'), P, pcols, 'tblProspects',
                {'Prospect key': 26, 'Account key': 20, 'Company': 26, 'Segment': 20, 'Full name': 24, 'Title': 28, 'Seniority': 18, 'Buying role': 16,
                 'Email': 28, 'Phone': 16, 'LinkedIn': 30, 'Country': 13, 'Industry': 20, 'Business line': 11, 'Status': 14, 'Outcome': 12,
                 'Meeting date': 11, 'Last touch': 11, 'Channel': 14, 'Owner / PIC': 16, 'Next action': 30, 'Notes': 60,
                 'History (dữ liệu khác nhau)': 35, 'Sources': 40, 'Data flag': 26},
                date_cols=('Meeting date', 'Last touch'))
    write_table(wb.create_sheet('Deals'), D, DEAL_COLS, 'tblDeals',
                {'Account key': 20, 'Company': 24, 'Deal ID': 13, 'Deal name': 40, 'Stage (HubSpot)': 16, 'Outcome': 10, 'Amount USD': 12,
                 'Project type': 12, 'Service': 22, 'Industry (HubSpot)': 22, 'Market': 12, 'Lead source': 16, 'Create date': 11, 'Close date': 11,
                 'Lost reason category': 22, 'Lost reason detail': 40, 'Owner': 16, 'Contact email': 28, 'Source': 28},
                date_cols=('Create date', 'Close date'), money_cols=('Amount USD',))
    rv = sorted(db.review, key=lambda r: (0 if r.get('Trạng thái') == 'Chờ bạn chọn' else 1 if r.get('Trạng thái') == 'Chưa gộp' else 2))
    write_table(wb.create_sheet('Cần kiểm tra'), rv, REVIEW_COLS, 'tblReview',
                {'Loại': 12, 'Bản ghi A (giữ lại)': 50, 'Key A': 24, 'Bản ghi B (gộp vào A)': 50, 'Key B': 24, 'Lý do gợi ý': 38,
                 'Gộp? (Yes/No)': 12, 'Ngày phát hiện': 12, 'Trạng thái': 22}, date_cols=('Ngày phát hiện',))
    write_table(wb.create_sheet('Lịch sử gộp'), db.log, LOG_COLS, 'tblLog',
                {'Ngày chạy': 16, 'File': 40, 'Nguồn (LLM/tool)': 16, 'Ghi chú': 60})

    wsrc = wb.create_sheet('Sources')
    wsrc.append(['Nguồn đã gộp']); wsrc['A1'].font = TITLE
    cols = ['Source', 'Loại', 'Số dòng dùng', 'Độ tin cậy', 'Link', 'Ghi chú']
    wsrc.append(cols)
    for c in range(1, 7): wsrc.cell(row=2, column=c).font = HF; wsrc.cell(row=2, column=c).fill = HDR
    for r in db.sources: wsrc.append([cellval(r.get(c)) for c in cols])
    wsrc.append([]); wsrc.append(['Nguồn KHÔNG gộp (và lý do)']); wsrc.cell(row=wsrc.max_row, column=1).font = TITLE
    wsrc.append(['File', 'Lý do'])
    for c in (1, 2): wsrc.cell(row=wsrc.max_row, column=c).font = HF; wsrc.cell(row=wsrc.max_row, column=c).fill = HDR
    for f, why in db.excluded: wsrc.append([f, why])
    for L, w in zip('ABCDEF', (55, 60, 12, 26, 40, 90)): wsrc.column_dimensions[L].width = w
    for row in wsrc.iter_rows(min_row=3):
        for c in row: c.alignment = WRAP

    wdb = wb.create_sheet('Dashboard')
    wdb['A1'] = 'Dashboard (tự cập nhật theo sheet Accounts / Prospects)'; wdb['A1'].font = TITLE
    ST = LISTS['Status']

    def block(r0, title, field, values, table='tblAccounts'):
        wdb.cell(row=r0, column=1, value=title).font = B
        hdr = [field] + ST + ['Tổng']
        for j, h in enumerate(hdr, 1):
            c = wdb.cell(row=r0 + 1, column=j, value=h); c.font = HF; c.fill = HDR
        for i, v in enumerate(values):
            r = r0 + 2 + i
            wdb.cell(row=r, column=1, value=v)
            for j, st in enumerate(ST, 2):
                wdb.cell(row=r, column=j, value=f'=COUNTIFS({table}[{field}],$A{r},{table}[Status],"{st}")')
            wdb.cell(row=r, column=len(hdr), value=f'=SUM(B{r}:{get_column_letter(len(hdr) - 1)}{r})').font = B
        return r0 + 3 + len(values)

    def top(field, rows, n=15):
        return [k for k, _ in Counter(s(r.get(field)) for r in rows if s(r.get(field))).most_common(n)]
    r = 3
    r = block(r, 'Accounts theo Business line', 'Business line', LISTS['Business line'])
    r = block(r, 'Accounts theo Segment (top 25)', 'Segment', top('Segment', A, 25))
    r = block(r, 'Accounts theo Country (top 15)', 'Country', top('Country', A))
    r = block(r, 'Accounts theo Industry', 'Industry', top('Industry', A, 20))
    r = block(r, 'Accounts theo Account type', 'Account type', LISTS['Account type'])
    r = block(r, 'Accounts theo Size band', 'Size band', LISTS['Size band'])
    r = block(r, 'Prospects theo Seniority', 'Seniority', LISTS['Seniority'], table='tblProspects')
    wdb.column_dimensions['A'].width = 30
    for L in 'BCDEF': wdb.column_dimensions[L].width = 15

    order_names = ['README', 'Dashboard', 'Accounts', 'Prospects', 'Deals', 'Cần kiểm tra', 'Lịch sử gộp', 'Sources', 'Lists']
    wb._sheets = [wb[n] for n in order_names]
    wb.active = 0
    wb.save(out)


# =====================================================================================================================
# Main
# =====================================================================================================================
def main():
    args = sys.argv[1:]
    dry = '--dry-run' in args
    scan = '--scan-existing' in args
    root = Path(__file__).resolve().parent.parent
    for a in args:
        if a.startswith('--root='): root = Path(a.split('=', 1)[1])
    dbp = root / 'GTM_Prospect_Database.xlsx'
    inbox = root / 'Inbox'; done_dir = inbox / 'Da xu ly'; backup = root / 'Backup'
    for d in (inbox, done_dir, backup): d.mkdir(exist_ok=True)
    if not dbp.exists():
        print(f'Không thấy {dbp.name} trong {root}'); return 1
    if (root / ('~$' + dbp.name)).exists():
        print('File database đang mở trong Excel. Đóng file rồi chạy lại.'); return 2

    print(f'Đọc {dbp.name} ...')
    db = DB(dbp)
    a0, p0 = len(db.accounts), len(db.prospects)
    ans = db.apply_review_answers()
    files = sorted(f for f in inbox.iterdir() if f.is_file() and not f.name.startswith(('.', '~$', '_')) and f.suffix.lower() in ('.xlsx', '.xlsm', '.csv', '.tsv'))
    others = [f.name for f in inbox.iterdir() if f.is_file() and not f.name.startswith(('.', '~$', '_')) and f not in files]
    reports = []
    for f in files:
        rep = Counter(); rep['note'] = ''; rep['llm'] = ''
        try:
            ingest_file(db, f, rep)
        except Exception as e:  # keep going with other files
            rep['note'] = f'LỖI khi đọc file: {e}'
        reports.append((f, rep))
    n_scan = db.scan_existing() if scan else 0
    merged, pmerged = db.finalize()
    now = dt.datetime.now()
    for f, rep in reports:
        db.log.append({'Ngày chạy': now.strftime('%Y-%m-%d %H:%M'), 'File': f.name, 'Nguồn (LLM/tool)': rep['llm'], 'Số dòng đọc': rep['rows'],
                       'Account mới': rep['acc_new'], 'Account khớp': rep['acc_match'], 'Prospect mới': rep['pro_new'],
                       'Prospect khớp': rep['pro_match'], 'Cặp cần kiểm tra': rep['review'], 'Dòng bỏ qua': rep['skipped'], 'Ghi chú': rep['note']})
    if ans or merged or pmerged or n_scan or not files:
        db.log.append({'Ngày chạy': now.strftime('%Y-%m-%d %H:%M'), 'File': '(bảo trì)', 'Nguồn (LLM/tool)': '', 'Số dòng đọc': 0,
                       'Account mới': 0, 'Account khớp': 0, 'Prospect mới': 0, 'Prospect khớp': 0, 'Cặp cần kiểm tra': n_scan, 'Dòng bỏ qua': 0,
                       'Ghi chú': f'Áp dụng Cần kiểm tra: {ans["yes"]} gộp, {ans["no"]} giữ riêng. Tự gộp vì trùng key: {merged} account, {pmerged} prospect.'
                                  + (f' Quét trùng lặp có sẵn: {n_scan} cặp.' if scan else '')})

    print()
    print('=== KẾT QUẢ ===')
    for f, rep in reports:
        print(f'• {f.name}: đọc {rep["rows"]} dòng → account mới {rep["acc_new"]}, khớp {rep["acc_match"]}; '
              f'prospect mới {rep["pro_new"]}, khớp {rep["pro_match"]}; cần kiểm tra {rep["review"]}; bỏ qua {rep["skipped"]}. {rep["note"]}')
    if not files: print('• Inbox trống.')
    if others: print(f'• Bỏ qua (không phải .xlsx/.csv): {", ".join(others)}')
    print(f'• Cần kiểm tra: áp dụng {ans["yes"]} Yes, {ans["no"]} No. Tự gộp vì trùng key: {merged} account, {pmerged} prospect.')
    if scan: print(f'• Quét trùng lặp có sẵn: {n_scan} cặp đưa vào Cần kiểm tra.')
    pending = sum(1 for r in db.review if r.get('Trạng thái') == 'Chờ bạn chọn')
    print(f'• Tổng: {len(db.accounts)} accounts ({len(db.accounts) - a0:+d}), {len(db.prospects)} prospects ({len(db.prospects) - p0:+d}). '
          f'Đang chờ bạn chọn: {pending} cặp.')
    if dry:
        print('\n(--dry-run: chưa ghi gì.)'); return 0
    bk = backup / f'GTM_Prospect_Database_{now:%Y%m%d-%H%M%S}.xlsx'
    shutil.copy2(dbp, bk)
    write_workbook(db, dbp)
    for f, rep in reports:
        if rep['note'].startswith('LỖI'): continue
        dest = done_dir / f'{now:%Y%m%d}_{f.name}'
        try: f.rename(dest)
        except OSError as e: print(f'  (không chuyển được {f.name}: {e})')
    print(f'\nĐã lưu {dbp.name}. Bản cũ: Backup/{bk.name}')
    return 0


if __name__ == '__main__':
    sys.exit(main())
