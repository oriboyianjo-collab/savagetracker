// Savage Tracker alerts – shared detection rules (v187; v192: unchanged rules, instant push via the Worker; v191: prefs.newsAll = every new news item, supersedes newsHold/newsWatch). Used by index.html, sw.js (importScripts) and copied into the Cloudflare Worker.
// Input is only the public news.json / reports.json plus the user's own ticker lists; nothing here is stored on the site.
(function(g){
  const TK = /^[A-Z][A-Z0-9.\-]{0,9}$/;
  const H = s => { let h = 5381; for(let i=0;i<s.length;i++) h = ((h*33) ^ s.charCodeAt(i))>>>0; return h.toString(36); };
  // Approved silent repair baseline: all news already published in the 897-item snapshot.
  // Hashes only; preserve saved seen/prefs/report state and all original news history.
  const NEWS_REPAIR_BASELINE = new Set(["n|11o6u0d","n|s9oo87","n|1pjrec8","n|1ugs740","n|1fcn3xn","n|yte7mr","n|szxjvh","n|1dpgs6g","n|1xkwcsd","n|1jwjo2a","n|o1ulht","n|kc1urh","n|1r28fr4","n|3vl41n","n|7w023r","n|4jf6pd","n|nywbhn","n|10r2aup","n|xlahkf","n|qgz9ef","n|1byz3vb","n|ebm63b","n|1rp01j6","n|1tencmx","n|1v3a46f","n|1tlkmke","n|2uer","n|ardk8d","n|6ro3ki","n|10is935","n|1rpelfp","n|16ox0gl","n|1ta62f2","n|lrqk8s","n|aoxqgx","n|aqpeyh","n|cntidx","n|40v2so","n|z6n2il","n|1i6hnrw","n|1ryt7el","n|ts4m1z","n|1hapjoh","n|kv15dw","n|18mkyvz","n|1gvu7jq","n|hl8n56","n|xolg9u","n|fndk8b","n|1c2hztl","n|jcnz5n","n|qfs4wz","n|zx8hsl","n|1gfmm89","n|shlf7f","n|fad7td","n|we9b55","n|16whscc","n|17ckc7k","n|46w3zz","n|1g4nv5o","n|nsvf80","n|1hrahj1","n|sf5nto","n|12yy2iw","n|12u4fln","n|1l805rq","n|n8ic30","n|ph6y42","n|19z5gk2","n|1tqowzc","n|wjd15","n|gm20wf","n|lobh8n","n|1f9wa41","n|10yrykm","n|1w7rjtu","n|12l75oe","n|t601we","n|11fj8dm","n|1roeyny","n|1e3di1y","n|188e9sh","n|1b9dqep","n|4g95pk","n|ggexdv","n|8r3hjq","n|gloaxj","n|ecpsbb","n|114qug5","n|1ytwx43","n|i216iu","n|7f4im8","n|1j722rc","n|1h1k7lc","n|19t618r","n|e300k7","n|ys9rol","n|j1lld4","n|1xawyly","n|1xrmr9v","n|1x2188q","n|qt8dkb","n|pdjsap","n|77e22o","n|wvr2eu","n|94y6xo","n|n86uap","n|r2gozb","n|kapk2m","n|6cpk1l","n|thn7hl","n|gneatx","n|nuivaw","n|fxy05t","n|k3wa0","n|3mcokj","n|1o92by7","n|8muaou","n|t0chh9","n|kxvyop","n|3nos0g","n|k2nrzd","n|1nt2bcl","n|1tkma7j","n|mvidys","n|ert1cl","n|1aew9bn","n|1ygfa85","n|o6kpvp","n|sq7x6j","n|1fip1x","n|2vbjli","n|tima2e","n|1sgne4p","n|hb921h","n|14wuyfm","n|1jvhkdj","n|1qpoaej","n|1d26t8u","n|1a1auua","n|1tk3s9z","n|1hzaclu","n|h9839a","n|sl43i2","n|hm6wec","n|rxpcn8","n|bze4jn","n|w8s3a9","n|1fj8a7v","n|1qvgsls","n|1blo9ai","n|1dgf91q","n|1bs4n5w","n|una796","n|qnwfgx","n|1n2cx5q","n|lhln8y","n|15xr6x3","n|1gq25fh","n|196okl7","n|uzs2or","n|e53kva","n|s1qyok","n|18h11cy","n|1gu2dzo","n|eniwl","n|ph8tgo","n|1dmfog7","n|xrzsdc","n|mklusv","n|zop0so","n|78i8go","n|7dyv7g","n|1nzxuhg","n|1ikebj","n|h023n0","n|z8fcp4","n|ns17yn","n|e8e6d9","n|car5sd","n|lwg915","n|x9wti1","n|ksikky","n|iap0c3","n|110yk0u","n|jtgw4","n|1gd886p","n|roxfaf","n|7rz3pu","n|1rorfo7","n|1owrmo","n|6g8g53","n|n1edd7","n|qwkxj8","n|1j1l2mn","n|1hh3s0t","n|1a49d9k","n|sgmis0","n|1cjctu1","n|aw6uk5","n|1qxo4j4","n|ckr60n","n|1s27cg8","n|uamfsb","n|cuy8w5","n|1ukmk6p","n|rn5su5","n|1bwbump","n|1llpa10","n|b7c7v7","n|o7g1jt","n|1vi6ut","n|1pgiiji","n|1nqwvrh","n|13bm28c","n|1r7lrg7","n|181g8ii","n|2av0dw","n|iejzn9","n|1h2pebv","n|80tz7c","n|4wurvh","n|1h6zto7","n|1nbuleg","n|19egkvw","n|1amo1lu","n|1v7f1a4","n|18l9l7m","n|l0e5l3","n|l80xxr","n|1yxk5kr","n|1us53bu","n|1o4qnko","n|qvpys7","n|qmeyu4","n|81hbwq","n|wk7p3z","n|1xqhxbt","n|qt0d6c","n|13lnxl3","n|flnvvw","n|1bh9btj","n|12lsf2g","n|g1e6dm","n|cdbjs0","n|1sun4gc","n|1f79otn","n|1w553z","n|tjz9w4","n|6tfd3r","n|106ljom","n|udoj6e","n|7nfk9g","n|d89x8u","n|19anglb","n|83unmq","n|134nf0p","n|ti83f8","n|fy5q","n|1p9bd93","n|1jsu90l","n|7s7co5","n|18t9kir","n|1t1efhk","n|19fx6rf","n|esdu0d","n|10xbm8h","n|2nvegz","n|tbcy6j","n|13rvspk","n|1ggfu63","n|1nge9ny","n|106cc63","n|earctm","n|1m0kty4","n|18mo44u","n|1ocd7s4","n|hhmgt6","n|8xl35m","n|i3xin8","n|z47lch","n|wu8ox6","n|14k6chm","n|rikqlz","n|1m0tzzk","n|1n2wyow","n|1l1a0hb","n|k3r7pv","n|7j87z0","n|ol3eho","n|1sd1w5p","n|1n76vv2","n|2z03h0","n|1s5ctvl","n|1jb9j46","n|iwz33t","n|1559avq","n|nvjflr","n|17g94mm","n|zurwqe","n|g0yalr","n|1nu9gi","n|vw1wr4","n|t6uqn4","n|1x29r89","n|tbhosy","n|14txfcb","n|aon7sj","n|1u9k4lr","n|1oay2a6","n|yjg3g8","n|193j1r8","n|1649zcd","n|h1sna0","n|bn8jfo","n|2hdzqk","n|pqjmte","n|17oi67n","n|58xyik","n|17p9p7t","n|1wcoyd5","n|yksdo4","n|6lc45h","n|qikevb","n|6y398j","n|1bwl44e","n|1w5q3b0","n|11k5jlk","n|m8tes6","n|1xy1bdq","n|qaqqcj","n|8vkq0q","n|vtc065","n|o6av52","n|1t93fnv","n|5vijs6","n|17m4wpu","n|ashgxg","n|1yjf5dl","n|ia5edj","n|wc89zq","n|5gd3ph","n|5lf0mj","n|1lweabb","n|19qghnb","n|2usmoc","n|1g0vpo4","n|1ml83h6","n|1jlae4w","n|13x7huz","n|1mbk1l3","n|zpunmj","n|l87nut","n|nwaw0y","n|1w41vu5","n|8jwywy","n|nkfd8m","n|wh46ee","n|1kbw39i","n|3z4q1l","n|4eqdqr","n|zy50cb","n|1yjvkkt","n|14ct18j","n|1tmrmrw","n|x1y6ib","n|14bjoof","n|1huoo5i","n|173l4ux","n|9s877m","n|2wyhjt","n|n6iyek","n|3g84dz","n|1xi167m","n|1wcig0f","n|1ywiedj","n|16fak24","n|212g3r","n|16z0jcc","n|sqx6g6","n|1a8753u","n|g5teli","n|n80hqt","n|119nqtb","n|70al83","n|2chzm0","n|n3f3dl","n|1hbug0y","n|1tbgh9f","n|u2lv3t","n|123r5qi","n|2xded0","n|16r5nud","n|1q4n680","n|10mmw3x","n|7z3guz","n|1tafjn1","n|1i6ixx6","n|1ywam1k","n|1mfriy7","n|1pfge18","n|bcizvx","n|crkwl0","n|dgtxlc","n|8enlel","n|ua1els","n|38gi5b","n|zkcfpy","n|13cqb","n|4wo9cl","n|ibjpqg","n|h8l09m","n|1yrurn9","n|mw3jv0","n|1grge7o","n|1rac5kg","n|wjr9fg","n|9v6kzo","n|qcbwjb","n|6yvh5v","n|18zs05h","n|19t8vbk","n|1w5jgwe","n|1k0cmfj","n|14pn9va","n|1qyitpk","n|1nhyvbv","n|1n3e6kq","n|1ctuptq","n|19wqq7o","n|13sqq3l","n|v5taqt","n|1wwz96v","n|3eish","n|scdb5z","n|1y3vnsc","n|apb0ns","n|7k2c27","n|17swacx","n|tqz7wk","n|1iwglw1","n|1ossp0","n|1klyzr2","n|18gsuhn","n|t9r5uh","n|gmzle0","n|1pfm77m","n|biqbxe","n|1uf98n5","n|1hbpoxn","n|wjuj74","n|m8k201","n|1g8bxjb","n|1v359us","n|1xgtsv4","n|12lktz2","n|btx7lm","n|ofyxk1","n|bkjwq0","n|s95skh","n|16bdfp","n|1f4i013","n|6ixqy0","n|783afl","n|93a7sb","n|d9blc8","n|1gp2gvw","n|qit3y1","n|mrq1kh","n|1bt12t7","n|1imirhu","n|eqpgva","n|1n2ew03","n|gul78a","n|1lhcq0g","n|u0tlbx","n|1jt2uxs","n|1tx6d7u","n|2630wh","n|1h9qdxh","n|1xv5urj","n|r01z4x","n|1x7b9ya","n|1hc0fo0","n|kah51j","n|1m47wbe","n|batvuz","n|b9sreo","n|yailhr","n|1ujwvuh","n|6dzm7t","n|cl1zx8","n|g1j1xp","n|1kiz1e6","n|vrfdsl","n|1rx2jcl","n|x8hh7i","n|1xl71ti","n|10n3p48","n|1eufym0","n|1bj1dxn","n|1w2mr2t","n|1h0ail5","n|q89tie","n|z3spvj","n|nvvov9","n|600dx3","n|1vfgx0n","n|hscod4","n|g7qhvf","n|k0lgh1","n|1wddkxj","n|4zkiin","n|1596t4j","n|nfmi1j","n|1ye6bja","n|dbqos7","n|cod15w","n|1i6etw4","n|1clp1sr","n|175hd7w","n|qx6p7m","n|1pp7iyx","n|15i52v6","n|1dqirxd","n|1d43s2b","n|1duzu0w","n|12orbt6","n|rh61a1","n|16opp3v","n|1wrbexg","n|v09jr8","n|pqycep","n|64536d","n|14ko2ac","n|d6vsme","n|1rc57ya","n|1xst0tt","n|15rk4h7","n|gijijo","n|v4xpos","n|1drcaw4","n|vkc5q9","n|qsr30","n|e1cl7h","n|1xjoz39","n|15o0bfz","n|1i0sg5","n|1meoyxv","n|1no0hqz","n|zrubjd","n|ik8d1c","n|1y1nnpb","n|1hfxzbn","n|e7sa4w","n|15qgv3p","n|8oog06","n|1v72irl","n|30ujvl","n|11cz7ow","n|wd7lze","n|1ogdnsw","n|1qhdykd","n|1opl7f3","n|19ubzql","n|1hk214x","n|16z3qcg","n|w08w6r","n|q3spx0","n|g4b7cz","n|s5okk4","n|r0tynb","n|tac885","n|1vgudal","n|yqgvid","n|jic7ki","n|iycuqe","n|qcotfd","n|1yy6yx7","n|1a6p5zo","n|1a12kyf","n|m14gbh","n|pywd66","n|zf5gzd","n|re4mj0","n|18o2js5","n|shl4b5","n|2cvn8b","n|yim1rb","n|bc9y6h","n|pnmlzl","n|oyk2r","n|1fwj7bi","n|4mi252","n|zv8n4j","n|tewm0b","n|jo7hct","n|mgvb13","n|y7w1yv","n|6h8kgu","n|3y16ya","n|4pw2e6","n|1hcqdgp","n|2ou5f9","n|1wyyuwr","n|1re53lc","n|6kmz29","n|ggf2gz","n|fcbcs5","n|wxmu7s","n|1userzs","n|iuuzmk","n|x5r7ks","n|fsik9s","n|1ubnton","n|48anvv","n|1u8514n","n|177cpdz","n|3tcru7","n|ogsxp8","n|elhi8e","n|1magnok","n|4b0hih","n|11pph59","n|1ajetdy","n|aea57x","n|1tiks2f","n|1shcbp1","n|p3ubvr","n|7py7s1","n|euefvn","n|136d7t2","n|w4nntp","n|9u1m5e","n|v5u5x","n|n94lhr","n|gll0jz","n|jebzh3","n|1bng767","n|9etqdy","n|b6vr9d","n|u000ly","n|1gyy1ke","n|a31f32","n|zmz06q","n|fe32xy","n|1eb3g6","n|1xskaru","n|11j7ite","n|ygu1hz","n|bkf8yi","n|e7vp39","n|1799mx9","n|16enpqt","n|uh897e","n|1rdzj3c","n|hk18rq","n|sc0v3g","n|4vinlk","n|1tyj6l6","n|1grc4m6","n|1tja2bl","n|1k6cr0c","n|76s0fy","n|rhz2l","n|11twua1","n|b9anjo","n|1b731cb","n|ihu0p7","n|zuiwh0","n|a6doxj","n|181e238","n|18ue16o","n|ei0zcn","n|1e4e8jw","n|tviqrx","n|1nh2h4y","n|7vswfv","n|i2ib0o","n|1w1f4h2","n|k6fxzf","n|xud80d","n|uy8lpy","n|a7z0ql","n|812h6v","n|1ap3ypi","n|1338sad","n|80mv3s","n|x2nocy","n|1tfynl9","n|5qlfhy","n|n5bdjn","n|5qijuy","n|163vp4z","n|1d6x4zz","n|bwocok","n|1cfja25","n|1qairq1","n|12qjegu","n|t1mzht","n|bo480p","n|15qz63o","n|zfte48","n|uip4ie","n|s7ob2q","n|q1g7cw","n|1mshhu","n|pgehak","n|1vb8t6h","n|1cza0cv","n|15slcex","n|1vbjm2h","n|1tiwnpb","n|p4qlo4","n|9z51w","n|1p3bma0","n|xebd7l","n|1sfdl1y","n|enjaaf","n|77plk0","n|1y51hvw","n|fb7paz","n|nnbiip","n|ep8p81","n|1pwoq4q","n|9ro3k8","n|1xaas8y","n|5nbau1","n|1p4vsgq","n|3a5z4o","n|1ipn1ns","n|fa3s27","n|zba61a","n|96r88e","n|14mfrrr","n|5i6icg","n|a27gg8","n|ifmpb3","n|j1g3lb","n|1xtubed","n|fi4u18","n|ab8qy9","n|1akbkek","n|1rv6i1e","n|1gxbdv8","n|1ndnztn","n|l3i7dm","n|n6yfe6","n|cttctb","n|z81cmy","n|1lekj6y","n|rojvxy","n|nneqo9","n|bb35xd","n|17i8bir","n|1hrhiy4","n|1xtjcnm","n|1q7mevz","n|diodbl","n|toya5r","n|8opb78","n|3720od","n|8wpp51","n|19pj56l","n|f4yw47","n|13jqbg2","n|vv42gh","n|191aydg","n|scbktm","n|1ugejr2","n|jtj7ya","n|coefr0","n|v6a11t","n|ovr00h","n|17jmg7w","n|ihv2mh","n|vym8jo","n|10h24qu","n|13b597e","n|1guijh3","n|yz1rph","n|xx1kgf","n|11iqrud","n|cerp1u","n|bw30wi","n|1l1h5ax","n|zb69kg","n|1trnogj","n|19rqrga","n|cqlhkt","n|1m9wpbu","n|1yctid3","n|sixskq","n|1lg6zoy","n|1txjj0z","n|fobomc","n|1qabfqy","n|mubhf6","n|1xx8fbh","n|1jlz3o6","n|rgx753","n|x1wn3x","n|1xz1ltb","n|g9mrxb","n|1qjddap","n|jjsdek","n|3tx641","n|14jw5zp","n|17j6h3n","n|8w0ywf","n|16lhqvl","n|10sqj0w","n|hqsvq9","n|tdn6t8","n|1ko91o4","n|1yfd97f","n|ju4bru","n|9i1xam","n|16ca7a4","n|1a4t04y","n|1agf0xg","n|1iqxn1","n|1qdloxk","n|1qxec2d","n|ozodub","n|1gfo31u","n|wuzdw4","n|rwiy6o","n|1sl685i","n|qzik50","n|18tn955","n|1drawi6","n|vqelnf","n|c1u4ns","n|fnjont","n|39jijm","n|1jhg3u6","n|1rhc428","n|1h8gev0","n|hcp1ge","n|58cyda","n|11h5ndk","n|1o5iprh","n|3cz039","n|sqslyz","n|tudmh","n|6907fc","n|a8km6","n|707sfr","n|1yze1gl","n|iz76th","n|1nw8ru6","n|1xyw57u","n|eudbcz","n|15etf94","n|t38lmr","n|1w9sbz0","n|1xzr0es","n|4n2a4d","n|jca7wj","n|ludb7d","n|vplvmg","n|123a8fg","n|1g1uugi","n|mydtgw","n|1ydh4of","n|1wulwp6","n|1k5lqis","n|8xmctn","n|1juaaqf","n|hgciis","n|1e3tc5o","n|konxp","n|12nxuqg","n|1ezf5jk","n|car1qo","n|1h5ehri","n|121rjut","n|1h5lp0w","n|14x3urk","n|kfhpc9","n|1qebjs8","n|ph00yg","n|hr8n94","n|1vo44l0","n|185bl1j","n|1u6vrru","n|1202mxy","n|qaoa9c","n|emdm85","n|1ubpk9r","n|3u0pna","n|1mie0jt","n|1i8h3y9","n|xzv7xo","n|z2nbya"]);
  const ilDate = off => new Date(Date.now() + (off||0)*864e5).toLocaleDateString('en-CA', {timeZone:'Asia/Jerusalem'});
  const ilHour = () => (+new Date().toLocaleString('en-US', {timeZone:'Asia/Jerusalem', hour:'numeric', hour12:false})) % 24;
  const SECTORS=['energy','materials','industrials','consumer-discretionary','consumer-staples','health-care','financials','information-technology','communication-services','utilities','real-estate'];
  function newsSelection(P){const n=P&&P.newsSelection;return n&&n.version===1?n:null;}
  function taggedSymbols(x){return x&&x.tags_version===1&&Array.isArray(x.symbols)?[...new Set(x.symbols.filter(t=>typeof t==='string'&&/^[A-Z][A-Z0-9.\-]{0,14}$/.test(t)))]:null;}
  function newsSectors(x){return x&&x.tags_version===1&&Array.isArray(x.sectors)?[...new Set(x.sectors.filter(t=>SECTORS.includes(t)))]:[];}
  function matchNews(x,P,hold,watch,muted){
    const n=newsSelection(P);if(!n)return null;
    if(!n.push)return {ok:false,symbols:[]};
    const all=taggedSymbols(x)||(n.mode!=='personal'||n.legacy?newsSyms(x):[]), live=all.filter(s=>!muted.has(s));
    if(n.mode==='all')return {ok:!all.length||!!live.length,symbols:live};
    if(n.mode==='macro')return {ok:newsCategory(x)==='macro'&&(!all.length||!!live.length),symbols:live};
    if(all.length&&!live.length)return {ok:false,symbols:[]};
    const want=new Set([...(n.hold?hold:[]),...(n.watch?watch:[]),...(n.symbols||[])]);
    const symbols=live.filter(s=>want.has(s));
    const sectors=newsSectors(x).filter(s=>(n.sectors||[]).includes(s));
    return {ok:!!symbols.length||!!sectors.length,symbols,sectors};
  }
  function newsSyms(x){ const s = new Set();
    String(x['חברה']||'').split(/[,\s/]+/).forEach(t=>{ t=t.trim().toUpperCase(); if(TK.test(t)) s.add(t); });
    (String(x['כותרת']||'').match(/\(([A-Z][A-Z0-9.\-]{0,9})\)/g)||[]).forEach(m=>s.add(m.slice(1,-1)));
    return [...s]; }
  function newsCategory(x){
    let raw='';
    for(const k of ['category','סוג','קטגוריה']){if(x&&x[k]!=null&&String(x[k]).trim()!==''){raw=String(x[k]).trim().toLowerCase();break;}}
    if(raw==='macro'||raw==='מאקרו')return 'macro';
    if(raw==='micro'||raw==='מיקרו')return 'micro';
    if(raw==='company'||raw==='companies')return 'micro';
    // Legacy labels and blanks are not a category. Map only when the item itself is a company story or a macro release; other topics stay under הכל.
    const legacy=!raw||raw==='stocks'||raw==='stock'||raw==='tech'||raw==='technology'||raw==='markets'||raw==='market'||raw==='דוחות';
    if(!legacy)return '';
    const title=String((x&&(x['כותרת']||x.title))||''), body=String((x&&(x['טקסט']||x.text||x['תוכן']))||''), blob=title+' '+body, syms=newsSyms(x);
    if(!syms.length&&/אופ["״']?ק\+|OPEC\+|מכסות תפוקת הנפט/i.test(blob))return 'macro';
    if(syms.length)return 'micro';
    if((raw==='markets'||raw==='market')&&/\([A-Z][A-Z0-9.\-]{0,9}\)/.test(body))return 'micro';
    if(/^(OpenAI|ONYX)\b/.test(title))return 'micro';
    return '';
  }
  const titleTicker = value => {
    const sym=typeof value==='string'?value.trim().toUpperCase():'';
    return /^[A-Z][A-Z0-9.\-]{0,14}$/.test(sym)?sym:'';
  };
  // v511: The Gap push text. Two fixed sentences, English, identical for every opted-in device: never a company
  // name, ticker, price, gap %, fair value or action word. The Worker and the sender script must use these.
  // v517: one alert per Gap review. Every text is a fixed sentence plus a validated ticker list, or a count, and
  // nothing else: the Worker enforces the same shapes, so no company name, price, figure or action word can reach a
  // device even if the sender is edited. The Gap is macro research, and a ticker is the only identifier that goes out.
  const GAP_PUSH = Object.freeze({
    title: 'The Gap',
    newPrefix: 'New research in The Gap: ',
    updatedPrefix: 'A review in The Gap was updated: ',
    updatedManyPrefix: 'Reviews in The Gap were updated: ',
    maxTickers: 4
  });
  function gapBody(kind, tickers, count){
    const n = Number(count) || 0;
    if(kind==='newCount') return n===1 ? '1 new review in The Gap' : n + ' new reviews in The Gap';
    if(kind==='statusCount') return n===1 ? '1 review in The Gap was updated' : n + ' reviews in The Gap were updated';
    const list = (Array.isArray(tickers)?tickers:[]).slice(0, GAP_PUSH.maxTickers).join(', ');
    if(kind==='status') return GAP_PUSH.updatedPrefix + list;
    if(kind==='statusMany') return GAP_PUSH.updatedManyPrefix + list;
    return GAP_PUSH.newPrefix + list;
  }
  function newsNotificationTitle(item){
    if(item?.kind==='frontier')return 'Frontier';
    if(item?.kind==='footnote')return 'The Footnote';
    if(!item||newsCategory(item)==='macro')return 'News';
    const symbols=Array.isArray(item.symbols)?item.symbols:[];
    const ticker=titleTicker(item.ticker)||symbols.map(titleTicker).find(Boolean)||newsSyms(item)[0];
    return ticker?ticker+' News':'News';
  }
  function notificationTitle(item,fallback=''){
    if(item.kind==='gap')return 'The Gap';   // v511: generic by design, the title carries no company
    if(item.kind==='frontier')return 'Frontier';
    if(item.kind==='footnote')return 'The Footnote';
    if(item.kind!=='news'||String(item.key||'').startsWith('more|'))return fallback;
    const title=item.notificationTitle||item.title;
    if(title==='News'||title==='The Footnote'||/^[A-Z][A-Z0-9.\-]{0,14} News$/.test(title))return title;
    const ticker=titleTicker(item.sym);
    return ticker?ticker+' News':'News';
  }
  function footnotePairs(items){
    const pairs=new Map();
    for(const row of Array.isArray(items)?items:[]){
      const id=typeof row?.id==='string'?row.id.trim():'';
      const title=typeof row?.title==='string'?row.title.trim():'';
      const suffix=/-(en|he)$/.exec(id)?.[1];
      const lang=row?.lang==='en'||row?.lang==='he'?row.lang:suffix||(/[\u0590-\u05ff]/.test(title)?'he':'en');
      const base=id.replace(/-(en|he)$/,'');
      if(!/^[a-z0-9][a-z0-9-]{0,95}$/.test(base)||!title||(suffix&&suffix!==lang))continue;
      const pair=pairs.get(base)||{id:base};
      if(!pair[lang]||(suffix&&pair[lang].id===base))pair[lang]={id,lang,title,ticker:titleTicker(row.ticker),
        summary:typeof row.summary==='string'?row.summary.trim():''};
      pairs.set(base,pair);
    }
    return [...pairs.values()].filter(p=>p.en&&p.he);
  }
  function footnoteAlerts(pairs,prefs,lang){
    if(prefs?.on===false||prefs?.footnote===false)return [];
    return pairs.map(pair=>{
      const row=lang==='he'?pair.he:pair.en;
      return {key:'fn|'+pair.id,kind:'footnote',sym:row.ticker,title:'The Footnote',
        body:(row.ticker?row.ticker+' — ':'')+row.title,lang:row.lang};
    });
  }
  // Frontier uses explicit language variants and a distinct notification key namespace.
  function frontierPairs(items){
    const rows=(Array.isArray(items)?items:[]).filter(row=>
      (row?.lang==='he'||row?.lang==='en')&&typeof row.id==='string'&&row.id.endsWith('-'+row.lang));
    return footnotePairs(rows);
  }
  function frontierAlerts(pairs,prefs,lang){
    if(!prefs||prefs.on===false||prefs.frontier===false)return [];
    return pairs.map(pair=>{
      const row=lang==='he'?pair.he:pair.en;
      return {key:'fr|'+pair.id,kind:'frontier',sym:row.ticker,title:'Frontier',body:row.title,lang:row.lang};
    });
  }
  const has = v => v!=null && String(v).trim()!=='' && !/^(לא|n\/?a|-|—)$/i.test(String(v).trim());
  const when = m => m==='before' ? 'לפני פתיחת המסחר' : m==='after' ? 'אחרי סגירת המסחר' : '';
  // -> [{key, kind:'news'|'rep', sym, title, body, base}]  (base=true: “already happened” type, swallowed on the very first run)
  // Select by the original publication/upload time, independent of append/prepend storage order.
  // Newest appended item wins timestamp ties; never mutate the published array or its timestamps.
  function newestNews(a, limit=80){
    const stamp=x=>{const s=String(x&&(x['הועלה']||x['תאריך'])||'').trim().replace('T',' ');return /^\d{4}-\d{2}-\d{2}(?: \d{2}:\d{2})?/.test(s)?s.slice(0,16):''};
    return (Array.isArray(a)?a:[]).map((x,i)=>({x,i,t:stamp(x)})).sort((a,b)=>b.t.localeCompare(a.t)||b.i-a.i).slice(0,limit).map(v=>v.x);
  }
  function detect(o){
    const en=o.lang==='en', ready=new Set(o.englishReadyIds||[]);
    const displayNews=x=>en&&ready.has(x['מזהה'])&&String(x['כותרת_en']||'').trim()?String(x['כותרת_en']).trim():String(x['כותרת']||'').trim();
    const timing=m=>en?(m==='before'?'Before market open':m==='after'?'After market close':''):when(m);
    const P = o.prefs||{}, hold = new Set(o.hold||[]), watch = new Set(o.watch||[]), muted = new Set(o.muted||[]), out = [];
    const want = sym => !muted.has(sym) && (hold.has(sym) || watch.has(sym));
    newestNews(o.news).forEach(x=>{
      const personal=matchNews(x,P,new Set(P.newsSelection?.holdSymbols||o.hold||[]),new Set(P.newsSelection?.watchSymbols||o.watch||[]),muted);
      if(personal&&!personal.ok)return;
      if(!personal&&P.newsMacro&&newsCategory(x)!=='macro')return;
      const broad=P.newsMacro||P.newsAll, all=newsSyms(x);
      if(!personal&&broad&&all.length&&all.every(s=>muted.has(s)))return;
      const syms=personal?personal.symbols:broad?all.filter(s=>!muted.has(s)):all.filter(s=>!muted.has(s)&&((P.newsHold&&hold.has(s))||(P.newsWatch&&watch.has(s))));
      if(!personal&&!syms.length&&!broad)return;
      const t = String(x['כותרת']||'').trim(); if(!t) return;
      // v512: a revision carries __rev (the content version the sender computed); it is a distinct notification for
      // the same article. A first publish has no __rev and keeps the key it has always had.
      const rv=typeof x.__rev==='string'&&/^[a-f0-9]{8,64}$/.test(x.__rev)?x.__rev:'';
      const key=rv&&x['מזהה']?'n|'+x['מזהה']+'|v:'+rv:'n|'+H(t+'|'+(x['הועלה']||x['תאריך']||'')); if(NEWS_REPAIR_BASELINE.has(key))return;
      out.push({key, kind:'news', sym:syms[0]||'', notificationTitle:newsNotificationTitle(x), title:syms.length ? (en?'📰 News about ':'📰 חדשות על ')+syms.join(', ') : (en?'📰 News':'📰 חדשות'), body:displayNews(x).slice(0,180), base:true});
    });
    const today = ilDate(0), tmr = ilDate(1), old = ilDate(-3), hr = ilHour();
    (Array.isArray(o.reports)?o.reports:[]).forEach(r=>{
      const sym = String(r['סימול']||'').toUpperCase(), d = String(r['תאריך']||'').slice(0,10); if(!sym || !d || !want(sym)) return;
      const pub = has(r['בפועל_EPS']) || has(r['הכנסות_בפועל']), nm = r['חברה']||sym;
      if(!pub && P.repBefore && d===tmr) out.push({key:'rb|'+sym+'|'+d, kind:'rep', sym, title:(en?'⏰ Earnings tomorrow: ':'⏰ מחר דוח: ')+sym, body:[nm, timing(r['מועד']), has(r['צפי_EPS'])?(en?'EPS estimate ':'צפי EPS ')+r['צפי_EPS']:''].filter(Boolean).join(' · ')});
      if(!pub && P.repMorning && d===today && hr>=7) out.push({key:'rm|'+sym+'|'+d, kind:'rep', sym, title:(en?'📊 Earnings today: ':'📊 דוח היום: ')+sym, body:[nm, timing(r['מועד']), has(r['צפי_EPS'])?(en?'EPS estimate ':'צפי EPS ')+r['צפי_EPS']:''].filter(Boolean).join(' · ')});
      if(pub && P.repPub && d>=old && d<=today) out.push({key:'rp|'+sym+'|'+d, kind:'rep', sym, title:(en?'✅ Earnings released: ':'✅ דוח פורסם: ')+sym, body:[nm, has(r['בפועל_EPS'])?'EPS '+r['בפועל_EPS']+(has(r['צפי_EPS'])?(en?' vs estimate ':' מול צפי ')+r['צפי_EPS']:''):''].filter(Boolean).join(' · '), base:true});
    });
    return out;
  }
  // Invisible RTL marks so Android notification text that starts in English still renders as a Hebrew sentence.
  // RLM (U+200F) sets the paragraph direction; RLE..PDF (U+202B..U+202C) wraps the text so the first Latin letter cannot flip it back to LTR.
  // Idempotent: already-marked strings are left unchanged. English notifications are left as-is.
  const RLM='\u200F', RLE='\u202B', PDF='\u202C';
  function notifyText(s, lang){
    s = s==null ? '' : String(s);
    if(lang==='en' || !s) return s;
    if(s.charAt(0)===RLM || s.charAt(0)===RLE) return s;
    return RLM+RLE+s+PDF;
  }
  g.AlertsCore = {SECTORS,newsSelection,taggedSymbols,newsSectors,matchNews,newsCategory,newsNotificationTitle,notificationTitle,footnotePairs,footnoteAlerts,frontierPairs,frontierAlerts,detect, newsSyms, ilDate, H, newestNews, notifyText, GAP_PUSH, gapBody};
})(typeof self!=='undefined' ? self : globalThis);
