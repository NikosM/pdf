// Μικρός συγγραφέας PDF: μία εικόνα ανά σελίδα και, προαιρετικά, αόρατο κείμενο για αναζήτηση.
var Pdf = (() => {
  // Κενή γραμματοσειρά του Tesseract (Apache 2.0): δεν σχεδιάζει τίποτα, μόνο κρατά θέση για το κείμενο
  const FONT = 'AAEAAAAKAIAAAwAgT1MvMlbeyJQAAAEoAAAAYGNtYXAACgA0AAABkAAAAB5nbHlmFSJBJAAAAbgAAAAYaGVhZAt48WUAAACsAAAANmhoZWEMAgQCAAAA5AAAACRobXR4BAAAAAAAAYgAAAAIbG9jYQAMAAAAAAGwAAAABm1heHAABAAFAAABCAAAACBuYW1l8usW2gAAAdAAAABLcG9zdAABAAEAAAIcAAAAIAABAAAAAQAAsJRxEF8PPPUEBwgAAAAAAM+a/G4AAAAA1MOn8gAAAAAEAAgAAAAAEAACAAAAAAAAAAEAAAgA//8AAAQAAAAAAAQAAAEAAAAAAAAAAAAAAAAAAAACAAEAAAACAAQAAQAAAAAAAQAAAAAAAAAAAAAAAAAAAAAAAwAAAZAABQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAUAAQABAAAAAAAAAAAAAAAAAAAAAAAAAAAAR09PRwBAAAAAAAAB//8AAAABAAGAAAAAAAAAAAAAAAAAAAABAAAAAAAABAAAAAAAAAIAAQAAAAAAFAADAAAAAAAUAAYACgAAAAAAAAAAAAAAAAAMAAAAAQAAAAAEAAgAAAMAADEhESEEAPwACAAAAAADACoAAAADAAAABQAWAAAAAQAAAAAABQALABYAAwABBAkABQAWAAAAVgBlAHIAcwBpAG8AbgAgADEALgAwVmVyc2lvbiAxLjAAAAEAAAAAAAAAAAAAAAAAAQAAAAAAAAAAAAAAAAAAAAA=';
  const enc = new TextEncoder(), hex4 = n => n.toString(16).padStart(4, '0');
  const f = n => (Math.round(n * 100) / 100).toString();
  const deflate = async u8 => new Uint8Array(await new Response(new Blob([u8]).stream().pipeThrough(new CompressionStream('deflate'))).arrayBuffer());
  const utf16 = s => 'FEFF' + [...Array(s.length).keys()].map(i => hex4(s.charCodeAt(i))).join('');

  function textLayer(words, X, Y, sx, sy, H) {
    let s = 'BT 3 Tr\n';
    for (const w of words) {
      const t = w.t.replace(/[\ud800-\udfff]/g, ''); if (!t) continue;
      const size = Math.max(1, (w.y1 - w.y0) * sy), width = Math.max(1, (w.x1 - w.x0) * sx);
      const tz = Math.max(1, 100 * width / (t.length * .5 * size));
      s += `/F0 ${f(size)} Tf ${f(tz)} Tz 1 0 0 1 ${f(X + w.x0 * sx)} ${f(H - (Y + w.y1 * sy))} Tm <${[...t + ' '].map(c => hex4(c.charCodeAt(0))).join('')}> Tj\n`;
    }
    return s + 'ET\n';
  }

  // pages: [{w, h, kind:'jpeg'|'bits', gray, data:Uint8Array, words?}], paper: 'a4' | 'fit'
  async function build(pages, { title, paper }) {
    const parts = [], off = []; let len = 0;
    const put = x => { const u = typeof x === 'string' ? enc.encode(x) : x; parts.push(u); len += u.length; };
    const obj = (n, body) => { off[n] = len; put(`${n} 0 obj\n${body}\nendobj\n`); };
    const stream = (n, dict, u8) => { off[n] = len; put(`${n} 0 obj\n<<${dict}/Length ${u8.length}>>\nstream\n`); put(u8); put('\nendstream\nendobj\n'); };
    put('%PDF-1.5\n'); put(new Uint8Array([37, 226, 227, 207, 211, 10]));
    const ocr = pages.some(p => p.words && p.words.length), base = 10;
    obj(1, '<</Type/Catalog/Pages 2 0 R>>');
    obj(2, `<</Type/Pages/Count ${pages.length}/Kids[${pages.map((_, i) => `${base + i * 3} 0 R`).join(' ')}]>>`);
    const d = new Date(), z = n => String(n).padStart(2, '0');
    obj(3, `<</Title<${utf16(title)}>/CreationDate(D:${d.getFullYear()}${z(d.getMonth() + 1)}${z(d.getDate())}${z(d.getHours())}${z(d.getMinutes())}${z(d.getSeconds())})>>`);
    if (ocr) {
      obj(4, '<</Type/Font/Subtype/Type0/BaseFont/GlyphLessFont/Encoding/Identity-H/DescendantFonts[5 0 R]/ToUnicode 6 0 R>>');
      obj(5, '<</Type/Font/Subtype/CIDFontType2/BaseFont/GlyphLessFont/CIDSystemInfo<</Registry(Adobe)/Ordering(Identity)/Supplement 0>>/FontDescriptor 7 0 R/CIDToGIDMap 8 0 R/DW 500>>');
      stream(6, '', enc.encode('/CIDInit /ProcSet findresource begin\n12 dict begin\nbegincmap\n/CIDSystemInfo <</Registry (Adobe) /Ordering (UCS) /Supplement 0>> def\n/CMapName /Adobe-Identity-UCS def\n/CMapType 2 def\n1 begincodespacerange\n<0000> <FFFF>\nendcodespacerange\n1 beginbfrange\n<0000> <FFFF> <0000>\nendbfrange\nendcmap\nCMapName currentdict /CMap defineresource pop\nend\nend\n'));
      obj(7, '<</Type/FontDescriptor/FontName/GlyphLessFont/Flags 5/FontBBox[0 0 500 1000]/Ascent 1000/Descent -1/CapHeight 1000/ItalicAngle 0/StemV 80/FontFile2 9 0 R>>');
      const map = new Uint8Array(131072); for (let i = 1; i < map.length; i += 2) map[i] = 1;
      stream(8, '/Filter/FlateDecode', await deflate(map));
      const ttf = Uint8Array.from(atob(FONT), c => c.charCodeAt(0)); stream(9, `/Length1 ${ttf.length}`, ttf);
    }
    for (let i = 0; i < pages.length; i++) {
      const p = pages[i], n = base + i * 3, land = p.w > p.h, ar = p.w / p.h;
      let W, H, w, h;
      if (paper === 'a4') {
        W = land ? 841.89 : 595.28; H = land ? 595.28 : 841.89;
        if (Math.abs(ar / (W / H) - 1) < .08) { w = W; h = H; } // φύλλο Α4: γεμίζει όλη τη σελίδα
        else { const s = Math.min((W - 48) / p.w, (H - 48) / p.h); w = p.w * s; h = p.h * s; }
      } else { const s = 841.89 / Math.max(p.w, p.h); W = w = p.w * s; H = h = p.h * s; }
      const X = (W - w) / 2, Y = (H - h) / 2;
      let c = `q ${f(w)} 0 0 ${f(h)} ${f(X)} ${f(Y)} cm /I Do Q\n`;
      const words = p.words && p.words.length; if (words) c += textLayer(p.words, X, Y, w / p.w, h / p.h, H);
      obj(n, `<</Type/Page/Parent 2 0 R/MediaBox[0 0 ${f(W)} ${f(H)}]/Contents ${n + 1} 0 R/Resources<</XObject<</I ${n + 2} 0 R>>${words ? '/Font<</F0 4 0 R>>' : ''}>>>>`);
      stream(n + 1, '/Filter/FlateDecode', await deflate(enc.encode(c)));
      const dim = `/Type/XObject/Subtype/Image/Width ${p.w}/Height ${p.h}`;
      if (p.kind === 'bits') stream(n + 2, `${dim}/ColorSpace/DeviceGray/BitsPerComponent 1/Filter/FlateDecode`, await deflate(p.data));
      else stream(n + 2, `${dim}/ColorSpace/DeviceRGB/BitsPerComponent 8/Filter/DCTDecode`, p.data);
    }
    const last = base + pages.length * 3, x = len; let t = `xref\n0 ${last}\n0000000000 65535 f \n`;
    for (let i = 1; i < last; i++) t += off[i] === undefined ? '0000000000 65535 f \n' : `${String(off[i]).padStart(10, '0')} 00000 n \n`;
    put(`${t}trailer\n<</Size ${last}/Root 1 0 R/Info 3 0 R>>\nstartxref\n${x}\n%%EOF\n`);
    return new Blob(parts, { type: 'application/pdf' });
  }
  // RGBA (ήδη ασπρόμαυρη) -> 1 bit ανά εικονοστοιχείο
  function bits({ data, w, h }) {
    const row = (w + 7) >> 3, o = new Uint8Array(row * h);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (data[(y * w + x) * 4] > 127) o[y * row + (x >> 3)] |= 128 >> (x & 7);
    return o;
  }
  return { build, bits };
})();
