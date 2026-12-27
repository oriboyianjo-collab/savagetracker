"""Read visible filing blocks, keeping the actual document order and HTML roles."""
from html import unescape
from html.parser import HTMLParser
import re

INDEXED_ITEM1_EXTRACTOR_VERSION = 1

ROLE = re.compile(r'^(?:i\s*t\s*e\s*m\s*s?)\s*(\d+)([a-z]?)(?:\s+(?:and|&)\s+2(?=\s*[.:]))?\s*[.:\-–—]*\s*(.*)$', re.I)
BUSINESS = re.compile(r'^(?:(?:description of (?:the )?)?b\s*u\s*s\s*i\s*n\s*e\s*s\s*s|business and general information|business and properties)[.:]?$',re.I)
INFORMATION = re.compile(r'^information on (?:the company|[a-z0-9][a-z0-9 ,.&#’’-]{2,65})[.:]?$',re.I)
OVERVIEW = re.compile(r'^(?:(?:(?:item\s*)?4\s*[.]?\s*)?b\s*[.:-]?\s*)?(?:business overview(?: of (?:the|our) company)?|overview(?: of (?:the|our) business)?|company overview|company background|intro(?:duction)?|our business|our company|general|business description|description of (?:the )?business)[.:]?$',re.I)
NEXT_SECTION = re.compile(r'^(?:[CD]\s*[.:]\s+)?(?:organizational structure|property, plants and equipment|business segments|our segments|sales and marketing|competition|research and development|human capital(?: management)?|intellectual property|available information|government regulation|our strategy|products(?: and services)?|risk factors|recent developments|operating and financial review)(?:[.:])?$',re.I)
NOISE = re.compile(r'^(?:part\s+[ivx]+[.:]?|(?:\d+|[ivxlcdm]{1,8})|table of contents|continued|page\s+\d+|back to contents)$',re.I)
META = re.compile(r'^(?:our \d{4} (?:annual|integrated) report|this (?:annual report|report on form)|cautionary (?:note|statement)|(?:all|these|such) forward[- ]looking statements|forward[- ]looking(?: statements)?|the information (?:required|called for)|the following (?:discussion|information).*incorporated|see (?:part|item|note|pages?)\b|for (?:more|additional) information[, ]|documents incorporated by reference|references (?:herein|in this report)|unless otherwise (?:stated|indicated)|as used (?:in this report|herein))',re.I)
HIDDEN={'script','style','head','ix:header','ix:hidden','ix:references','ix:resources','ix:exclude'}
BLOCK={'p','div','h1','h2','h3','h4','h5','h6','td','th','tr','li','section','article','caption','pre','center'}
EMPH={'b','strong','h1','h2','h3','h4','h5','h6'}

def clean(t): return ' '.join(t.replace('\u200b','').replace('\ufeff','').split())

class VisibleBlocks(HTMLParser):
    def __init__(self):
        super().__init__(convert_charrefs=True);self.stack=[];self.text=[];self.out=[];self.layout=[];self.coords=None;self.anchor_at={};self.links=[];self.link=None
    def flush(self):
        if self.text:
            t=clean(''.join(a for a,*_ in self.text))
            if t:
                total=max(1,sum(len(a.strip()) for a,*_ in self.text)); weights=[sum(len(a.strip()) for a,*flags in self.text if flags[i])/total for i in range(4)]
                self.out.append((t,*weights)); self.layout.append(self.coords)
            self.text=[];self.coords=None
    def handle_starttag(self,tag,attrs):
        a=dict(attrs);style=(a.get('style') or '').lower();hidden=tag in HIDDEN or 'hidden' in a or bool(re.search(r'display\s*:\s*none|visibility\s*:\s*hidden',style)); link=tag=='a' and (a.get('href') or '').startswith('#'); strong=tag in EMPH or bool(re.search(r'font-weight\s*:\s*(?:bold|[6-9]00)',style));
        if tag in BLOCK and not any(x[1] for x in self.stack):self.flush()
        if not any(x[1] for x in self.stack):
            for key in ('id','name'):
                if a.get(key) and (tag in BLOCK or tag=='a'): self.anchor_at.setdefault(a[key],len(self.out))
            if link:self.link=((a.get('href') or '')[1:],[])
        if tag=='br':self.text.append((' ',False,False,False,False))
        xy=lambda key: (float(m[1]) if (m:=re.search(r'(?:^|;)\s*'+key+r':\s*(-?[0-9.]+)pt',style)) else None) if ('position:' in style or 'position :' in style) else None
        if tag not in {'br','hr','img','meta','input','link','area','col','source','wbr','base'}:self.stack.append((tag,hidden,link,strong,tag in ('table','td','th'),tag in ('sup',),xy('top') if tag=='div' and 'line-height' in style else None,xy('left') if tag=='span' else None))
    def handle_startendtag(self,tag,attrs):
        self.handle_starttag(tag,attrs);self.handle_endtag(tag)
    def handle_endtag(self,tag):
        if tag=='a' and self.link:
            ref,chars=self.link;self.links.append((clean(''.join(chars)),ref));self.link=None
        if tag in BLOCK and not any(x[1] for x in self.stack):self.flush()
        for i in range(len(self.stack)-1,-1,-1):
            if self.stack[i][0]==tag:del self.stack[i:];break
    def handle_data(self,s):
        if any(x[1] for x in self.stack):return
        if not self.text or all(not a.strip() for a,*_ in self.text):
            top=next((x[6] for x in reversed(self.stack) if x[6] is not None),None)
            left=next((x[7] for x in reversed(self.stack) if x[7] is not None),None)
            if top is not None and left is not None:self.coords=(top,left)
        flags=tuple(any(x[i] for x in self.stack) for i in (2,3,4,5))
        self.text.append((s,*flags))
        if self.link:self.link[1].append(s)

def document_blocks(raw, with_refs=False):
    if isinstance(raw,bytes):raw=raw.decode('utf-8','replace')
    if not re.search(r'<(?:html|body|div|p|table|h\d)\b',raw,re.I):
        out=[(clean(l),0,0,0,0) for l in raw.splitlines() if clean(l)]
        return (out,[],{}) if with_refs else out
    reader=VisibleBlocks();reader.feed(raw);reader.close();reader.flush()
    out=[]; coords=[]; indices=[]
    for b,xy in zip(reader.out,reader.layout):
        if out and xy and coords[-1] and not (b[1]>.3 or b[2]>.5 or out[-1][2]>.5 or NOISE.fullmatch(b[0])):
            old=coords[-1]; dy=xy[0]-old[0]
            if 7<=dy<=15 and xy[1]<=old[1]+1.2:
                prior=out[-1]; out[-1]=(prior[0]+' '+b[0],*prior[1:]);coords[-1]=xy;indices.append(len(out)-1);continue
        out.append(b); coords.append(xy);indices.append(len(out)-1)
    targets={k:indices[v] for k,v in reader.anchor_at.items() if v<len(indices)}
    return (out,reader.links,targets) if with_refs else out

def heading(blocks,j,foreign):
    t,links,strong,table,_=blocks[j]
    if links>.45 or len(t)>100:return None
    m=ROLE.fullmatch(t)
    if not m or m[1]!=('4' if foreign else '1') or m[2]:return None
    target=INFORMATION if foreign else BUSINESS
    if target.fullmatch(m[3]):return j+1
    if not m[3] and j+1<len(blocks) and target.fullmatch(blocks[j+1][0]) and blocks[j+1][1]<.45:return j+2
    return None

def end_heading(b,foreign):
    t,links,strong,table,_=b
    if len(t)>120 or links>.45:return False
    m=ROLE.fullmatch(t)
    if not m:return False
    if foreign:return (m[1],m[2].lower()) in {('4','a'),('5','')} and (strong>.4 or re.search(r'operating|unresolved',m[3],re.I))
    return (m[1],m[2].lower()) in {('1','a'),('1','b'),('2','')} and (strong>.4 or re.search(r'risk factors|properties|staff comments',m[3],re.I))

_LIST_INTRO = re.compile(r'^the (?:primary|principal|main) (?:business )?(?:activities|operations)\b.{1,165}\bas follows:$', re.I)
_TICKER_ONLY = re.compile(r'^(?:(?![.!?]\s).){20,220}\b(?:units|shares|stock)\s+(?:(?:are|is)\s+)?(?:publicly\s+)?(?:traded|listed)\s+on\b.{1,125}\bticker symbol\b', re.I)
_PARTNERSHIP_INTRO = re.compile(r'^we are a [a-z ]{2,30}(?:master )?limited partnership\.\s+we are managed by our general partner\b', re.I)
_OPERATING_WORDS = re.compile(r'\b(?:provides?|manufactures?|produces?|distributes?|develops?|operates?|sells?|engaged in|customers)\b',re.I)


def business_list(blocks, start, stop):
    """Keep an explicitly introduced business paragraph with its visible list, verbatim."""
    if not _LIST_INTRO.fullmatch(blocks[start][0]):
        return ''
    entries=[]
    for text, links, _, table, _ in blocks[start+1:min(stop,start+12)]:
        if links > .25 or table > .8 or not re.match(r'^[•◦▪●]\s*\S',text):
            break
        entries.append(text)
    return ' '.join([blocks[start][0],*entries]) if 2 <= len(entries) <= 10 and re.search(r'[.!?;]$',entries[-1]) else ''


def is_body(b):
    t,links,strong,table,sup=b
    if links>.4 or sup>.4 or len(t)<15 or not re.match(r'^[A-Z“\"(]',t) or t[:1].isdigit() or NOISE.fullmatch(t) or META.search(t) or re.fullmatch(r'.{1,100}\s+\d{1,4}',t):return False
    if re.match(r'(?i)^(?:in this (?:annual |quarterly )?report(?: on form [\w-]+)?|when used in this report)\s*[,;:]\s*(?:\(i\)\s*)?(?:references? to|the terms? |unless otherwise (?:stated|indicated))',t):return False
    if re.match(r'(?i)^unless (?:the )?context (?:otherwise requires|requires otherwise)',t):return False
    if (_TICKER_ONLY.search(t) or _PARTNERSHIP_INTRO.search(t)) and not _OPERATING_WORDS.search(t):return False
    if re.match(r'(?i)^references (?:in this (?:annual |quarterly )?report|herein)\b',t):return False
    if re.fullmatch(r'(?is)(?:the terms?|in this (?:report|filing)|references?)\b[^.!?]{5,260}\b(?:refer to|mean|include)\b[^.!?]{4,180}[.!?]', t):return False
    if re.search(r'(?i)^(?:see|refer to|as discussed in|the following table|for the year|item \d|description of business pages?\s)',t):return False
    if strong>.85 and not re.search(r'[.!?][”"\')]*$',t):return False
    return bool(re.search(r'[.!?][”"\')]*(?:\s|$)',t) or (len(t)>105 and strong<.8))

def indexed_business_opening(raw, blocks, links, anchors):
    """Follow a corroborated cross-reference in a 10-K index, not an unlinked page mention."""
    if isinstance(raw, bytes):
        raw=raw.decode('utf-8','replace')
    if not re.search(r'\bbusiness summary\b',raw,re.I):
        return None
    table_text=[b[0].casefold() if b[3]>.8 else None for b in blocks]
    visible_rows={tuple(table_text[i:i+width]) for width in (2,3) for i in range(len(table_text)-width+1)
                  if table_text[i] in {'business summary', 'item 1', 'item 1.'}}
    item_rows=set(); summary_rows=set()
    for row in re.finditer(r'<tr\b[^>]*>.*?</tr>',raw,re.I|re.S):
        html_cells=re.findall(r'<td\b[^>]*>(.*?)</td>',row[0],re.I|re.S)
        if not (2 <= len(html_cells) <= 3):
            continue
        cells=[clean(unescape(re.sub(r'<[^>]*>',' ',m))) for m in html_cells]
        if tuple(t.casefold() for t in cells) not in visible_rows:
            continue
        page=re.fullmatch(r'(?:page\s+)?(\d{1,4})',cells[-1],re.I)
        if not page:
            continue
        refs=set(re.findall(r'''<a\b[^>]*?\shref\s*=\s*["']#([a-z0-9_.:-]{1,180})["']''',html_cells[-1],re.I))
        if len(refs)!=1:
            continue
        ref=next(iter(refs))
        if len(cells)==3 and re.fullmatch(r'item\s*1\.?',cells[0],re.I) and BUSINESS.fullmatch(cells[1]):
            item_rows.add((page[1],ref))
        elif len(cells)==2 and re.fullmatch(r'business summary',cells[0],re.I):
            summary_rows.add((page[1],ref))
    targets=item_rows & summary_rows
    if len(item_rows)!=1 or len(targets)!=1:
        return None
    page,ref=next(iter(targets)); at=anchors.get(ref)
    if at is None or sum(label==page and target==ref for label,target in links)<2:
        return None
    for j in range(at,min(at+6,len(blocks)-1)):
        head,links,strong,table,_=blocks[j]
        if end_heading(blocks[j],False):
            break
        if not (head.casefold()=='business summary' and links<.25 and strong>.5 and table<.5):
            continue
        for i in range(j+1,min(j+9,len(blocks)-1)):
            title,linked,weight,in_table,_=blocks[i]
            if end_heading(blocks[i],False) or NEXT_SECTION.fullmatch(title):
                break
            if (re.fullmatch(r'description of (?:the )?business',title,re.I) and linked<.25 and weight>.5 and in_table<.5
                    and is_body(blocks[i+1]) and blocks[i+1][3]<.5):
                return j,i+1
        break
    return None


def locate(raw,form):
    blocks,links,anchors=document_blocks(raw,with_refs=True);foreign=form.startswith(('20-F','40-F')); results=[]
    for j in range(len(blocks)):
        k=heading(blocks,j,foreign)
        if k is None:continue
        stop=next((n for n in range(k,min(k+2500,len(blocks))) if end_heading(blocks[n],foreign) or heading(blocks,n,foreign) is not None), min(k+2500,len(blocks)))
        cut=min(stop,k+(340 if foreign else 32)); choices=[]; first_prose=None
        for n in range(k,cut):
            t,*_=blocks[n]
            if OVERVIEW.fullmatch(t) and blocks[n][1]<.4:choices.append(n+1)
            if first_prose is None and is_body(blocks[n]):first_prose=n
            if not foreign and (NEXT_SECTION.fullmatch(t) or n>=k+16):break
            if foreign and re.match(r'(?i)^[CD]\s*[.]\s*(?:organizational|property)',t):break
        if foreign and not choices:continue
        if foreign:
            formal=[n for n in choices if re.match(r'(?i)^(?:(?:item\s*)?4\s*[.]?\s*)?b[.:-]?\s*business overview\b',blocks[n-1][0]) or (n>=k+2 and re.fullmatch(r'(?i)(?:4[.]?)?b[.]?',blocks[n-2][0]))]
            labeled=[n for n in choices if re.search(r'(?i)business overview',blocks[n-1][0])]
            begin=(formal or labeled or choices)[0]
        else:
            primary=[n for n in choices if not re.fullmatch(r'(?i)(?:our business|general)[.:]?',blocks[n-1][0]) or first_prose is None or n<=first_prose]
            begin=primary[0] if primary else k
            if first_prose is not None and first_prose < begin and re.match(r'(?i)^(?:we (?:were )?incorporated|[a-z][a-z0-9 &.,-]{2,90} was incorporated)\b',blocks[first_prose][0]):
                begin=first_prose
        end=min(stop,begin+14); pick=None; copy=''
        for n in range(begin,end):
            t,*_=blocks[n]
            if foreign and re.match(r'(?i)^(?:(?:4\s*[.]?\s*)?[cd]\s*[.:]\s*)?(?:organizational structure|property, plants? and equipment)\b',t):break
            if not foreign and NEXT_SECTION.fullmatch(t) and not (not choices and re.fullmatch(r"(?i)products[.:]?",t)):break
            if not foreign and (series := business_list(blocks,n,end)):
                pick=n;copy=series;break
            if is_body(blocks[n]):pick=n;copy=t;break
        if pick is not None and blocks[j][3]>.8 and blocks[pick][3]>.8 and not re.match(r'^[A-Za-z]',blocks[pick][0]):continue
        if pick is None:continue
        # A short span ending immediately in another report item is almost always an unlinked TOC.
        score=(int(bool(choices)),int(blocks[j][3]<.8),-j,int(bool(stop<len(blocks) and end_heading(blocks[stop],foreign))))
        results.append((score,j,begin,pick,stop,copy))
    if not results and not foreign:
        # A same-document target and an explicit Business heading are both required.
        # Ignore page numbers, an About link by itself, a general Overview link,
        # or a link to any exhibit, other company, financial note, or external page.
        candidates=set()
        for label,ref in links:
            if ref not in anchors or not BUSINESS.fullmatch(label):continue
            at=anchors[ref]
            for j in range(at,min(at+9,len(blocks)-1)):
                t,linked,weight,table,_=blocks[j]
                if not BUSINESS.fullmatch(t) or linked>.25 or weight<.4 or table>.8:continue
                if not OVERVIEW.fullmatch(blocks[j+1][0]) or blocks[j+1][1]>.25:continue
                if j+2<len(blocks) and is_body(blocks[j+2]) and blocks[j+2][3]<.8:candidates.add(j+2)
        if len(candidates)==1:
            i=candidates.pop();return '\n\n'.join(v[0] for v in blocks[i-2:i+2]),[blocks[i][0]]
        if not candidates and form.startswith('10-K') and (pair:=indexed_business_opening(raw,blocks,links,anchors)):
            j,i=pair;return '\n\n'.join(v[0] for v in blocks[j:i+1]),[blocks[i][0]]
    if not results and form in {'20-F', '20-F/A'}:
        from foreign import cross_referenced_opening
        if pair := cross_referenced_opening(blocks, is_body):
            head, para = pair
            return '\n\n'.join(b[0] for b in blocks[head:para+1]), [blocks[para][0]]
    if not results:return '',[]
    _,j,b,i,z,text=max(results)
    return '\n\n'.join(x[0] for x in blocks[j:min(z,i+8)]),[text]
