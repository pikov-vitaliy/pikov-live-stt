(() => {
  'use strict';
  const instances = new WeakMap();
  const colors = {idle:'#273733', recording:'#af2010', processing:'#87430e', ready:'#14604a', error:'#84140a'};
  const clamp = n => Math.min(1, Math.max(0, Number(n) || 0));
  const attr = (node,key,value) => {
    if (node.getAttribute(key) !== String(value)) node.setAttribute(key,value);
  };
  const transform = (node,value) => attr(node,'transform',value);
  function fit(node,text,width,size) {
    node.textContent = text;
    node.removeAttribute('textLength');
    attr(node,'font-size',size);
    if (!text) return;
    const length = node.getComputedTextLength();
    if (length > width) {
      // Keep short labels tall, including Cyrillic capitals with accents.
      attr(node,'font-size',Math.max(size * .74, size * width / length));
      attr(node,'lengthAdjust','spacingAndGlyphs');
      attr(node,'textLength',width);
    }
  }
  function lines(text) {
    const chars = Array.from(text.trim().replace(/\s+/gu,' ')).slice(0,40);
    const rows = [];
    while (chars.length > 15 && rows.length < 2) {
      let cut = chars.lastIndexOf(' ',15);
      if (cut < Math.max(6, chars.length - (2-rows.length)*15)) cut = 15;
      rows.push(chars.splice(0,cut).join('').trim());
      if (chars[0] === ' ') chars.shift();
    }
    rows.push(chars.join(''));
    return rows;
  }
  function mount(svg) {
    const get = name => svg.querySelector('#st-'+name);
    const reels = Array.from(svg.querySelectorAll('.st-spool'));
    const record = get('vinyl'), arm = get('arm'), paw = get('paw');
    const needles = [get('needle0'),get('needle1')], bulbs = [get('bulb0'),get('bulb1')];
    const sheet = get('sheet'), paperNodes = ['paperName','paperWords','paperEnd'].map(get);
    const doc = svg.ownerDocument, view = doc.defaultView;
    const reduced = view.matchMedia('(prefers-reduced-motion: reduce)');
    let timer, last = 0, tapeAngle = 0, discAngle = 0, phase = 0;
    let mode, position, sign, paper, inputs, moving, dirty = false;
    const visible = () => svg.isConnected && !doc.hidden && !reduced.matches;
    function stop() {
      view.clearTimeout(timer);
      timer = undefined;
    }
    function dispose() {
      stop();
      observer.disconnect();
      doc.removeEventListener('visibilitychange',wake);
      reduced.removeEventListener('change',wake);
      instances.delete(svg);
    }
    function schedule() {
      if (timer === undefined && (moving || dirty) && visible())
        timer = view.setTimeout(frame, Math.max(1, Math.ceil(67 - (view.performance.now()-last))));
    }
    function meters() {
      inputs.forEach((value,i) => {
        transform(needles[i],'translate(0 50) rotate('+Math.round(-48+94*value)+')');
        attr(bulbs[i],'fill',value>0?'#99ffaf':'#937453');
      });
      dirty = false;
    }
    function placeArm() {
      const angle = position === null ? -11 : 18 + 18*position;
      transform(arm,'rotate('+angle.toFixed(3)+') scale(1 .9)');
    }
    function frame() {
      timer = undefined;
      if (!svg.isConnected) return dispose();
      if (!visible()) return;
      const now = view.performance.now();
      if (now-last < 67) return schedule();
      const elapsed = Math.min(110,now-last);
      last = now;
      if (dirty) meters();
      if (position !== null) {
        placeArm();
        discAngle = (discAngle + elapsed*.2) % 360;
        transform(record,'rotate('+discAngle.toFixed(2)+')');
      } else if (mode === 'recording') {
        phase += elapsed*.008;
        const tap = Math.max(...inputs) * (Math.cos(phase)-1) * 2;
        transform(paw,'rotate('+tap.toFixed(2)+' 1005 150)');
        tapeAngle = (tapeAngle + elapsed*.029) % 360;
        for (const reel of reels) transform(reel,'rotate('+(+reel.dataset.start + tapeAngle).toFixed(2)+')');
      } else if (mode === 'processing') {
        phase += elapsed*.011;
        transform(paw,'rotate('+(-2+2*Math.cos(phase)).toFixed(2)+' 1005 150)');
        transform(sheet,'translate(862 '+(16-Math.floor(phase/4)%5)+')');
      }
      schedule();
    }
    function wake() {
      stop();
      last = view.performance.now();
      if (visible()) schedule();
    }
    function setPlay(value) {
      const play = mode === 'ready' && value != null && value !== '' && Number.isFinite(+value) ? clamp(value) : null;
      attr(svg,'data-play',play ?? '');
      if (position === play) return;
      const seeking = position != null && play !== null;
      position = play;
      if (seeking) {
        if (!visible()) placeArm();
        return;
      }
      placeArm();
      attr(get('pilot'),'fill',play === null?'#884834':'#9bffac');
      moving = mode === 'recording' || mode === 'processing' || play !== null;
      wake();
    }
    const observer = new view.MutationObserver(changes => {
      if (!svg.isConnected) return dispose();
      if (changes.some(c=>c.type==='attributes')) setPlay(svg.dataset.play);
    });
    observer.observe(doc,{subtree:true,childList:true});
    observer.observe(svg,{attributes:true,attributeFilter:['data-play']});
    doc.addEventListener('visibilitychange',wake);
    reduced.addEventListener('change',wake);
    function update(data) {
      const next = Object.hasOwn(colors,data.state) ? data.state : 'idle';
      const changed = mode !== next;
      if (changed) {
        mode = next;
        position = undefined;
        attr(svg,'data-state',mode);
        attr(get('lightbox'),'fill',colors[mode]);
        const hot = mode==='recording' || mode==='error';
        attr(get('halo'),'fill',hot?'url(#st-red)':'url(#st-glow)');
        attr(get('halo'),'opacity',hot?1:.45);
        transform(sheet,'translate(862 '+(mode==='idle'&&!data.paper?39:mode==='ready'?9:16)+')');
        transform(get('catHead'),'translate(1031 87) rotate('+(mode==='error'?-12:mode==='ready'?2:-7)+')');
        attr(get('eyes'),'d',mode==='error'?'M-31 2v5M17 2v5':mode==='ready'?'M-37 5q7-10 16 0M9 5q9-10 16 0':'M-37 4q6 9 16 1M9 5q8 8 16-2');
        paw.removeAttribute('transform');
      }
      setPlay(data.play);
      if (sign !== String(data.sign ?? '')) {
        sign = String(data.sign ?? '');
        fit(get('signal'),sign,178,23);
        attr(svg,'aria-label',sign);
      }
      if (paper !== String(data.paper ?? '') || changed) {
        paper = String(data.paper ?? '');
        if (mode==='idle') transform(sheet,'translate(862 '+(paper?16:39)+')');
        const rows = lines(paper);
        paperNodes.forEach((node,i)=>{
          attr(node,'y',21+15*i+(3-rows.length)*6);
          fit(node,rows[i]||'',94,rows.length===3?11.8:13);
        });
      }
      const levels = [clamp(data.computer),clamp(data.mic)];
      if (changed || levels.some((n,i)=>n!==inputs[i])) {
        inputs = levels;
        dirty = true;
        if (changed || !visible()) meters();
        else schedule();
      }
    }
    return update;
  }
  window.studio = function studio(element,state) {
    const svg = element.matches('.st-scene') ? element : element.querySelector('.st-scene');
    if (!svg?.isConnected) return;
    if (!instances.has(svg)) instances.set(svg,mount(svg));
    instances.get(svg)(state);
  };
})();
