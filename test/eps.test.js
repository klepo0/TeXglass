'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const zlib = require('zlib');
const Eps = require('../src/eps.js');
const A = require('../src/arxiv.js');

// The shape of an xfig (fig2dev) figure: a prolog of procedures, then the drawing.
const FIG = String.raw`%!PS-Adobe-2.0 EPSF-2.0
%%Creator: fig2dev Version 3.2
%%BoundingBox: 0 0 100 50
/$F2psDict 200 dict def
$F2psDict begin
$F2psDict /mtrx matrix put
/col-1 {0 setgray} bind def
/col4 {1.000 0.000 0.000 srgb} bind def
end
save
-10.0 60.0 translate
1 -1 scale
/l {lineto} bind def /m {moveto} bind def /n {newpath} bind def /s {stroke} bind def
/gs {gsave} bind def /gr {grestore} bind def /srgb {setrgbcolor} bind def /sc {scale} bind def
/slw {setlinewidth} bind def /tr {translate} bind def /cp {closepath} bind def /ef {eofill} bind def
/ff {findfont} bind def /scf {scalefont} bind def /sf {setfont} bind def /sh {show} bind def
/rm {rmoveto} bind def /sw {stringwidth} bind def
/DrawEllipse {
	/endangle exch def /startangle exch def /yrad exch def /xrad exch def /y exch def /x exch def
	/savematrix mtrx currentmatrix def
	x y tr xrad yrad sc 0 0 1 startangle endangle arc
	closepath savematrix setmatrix
	} def
/$F2psBegin {$F2psDict begin /$F2psEnteredState save def} def
/$F2psEnd {$F2psEnteredState restore end} def
$F2psBegin
10 setmiterlimit
 0.06000 0.06000 sc
7.500 slw
% Polyline
n 300 300 m 1500 300 l 1500 900 l gs col4 s gr
% Ellipse
n 600 600 150 75 0 360 DrawEllipse gs 0.00 setgray ef gr
[60] 0 setdash
n 300 900 m 900 900 l gs col-1 s gr
[] 0 setdash
/Symbol ff 180.00 scf sf
900 600 m
gs 1 -1 sc (a) dup sw pop 2 div neg 0 rm col-1 sh gr
/Times-Italic ff 180.00 scf sf
1200 600 m
gs 1 -1 sc (x<1) col-1 sh gr
$F2psEnd
showpage
`;

test('an xfig EPS figure becomes SVG: lines, colours, ellipses, dashes and text', () => {
  const r = Eps.toSvg(FIG);
  assert.ok(r, 'something was drawn');
  assert.equal(r.partial, false);
  const { svg } = r;
  assert.match(svg, /^<svg xmlns="http:\/\/www.w3.org\/2000\/svg" width="100pt" height="50pt" viewBox="0 -50 100 50">/);
  assert.match(svg, /<rect x="0" y="-50" width="100" height="50" fill="#fff"\/>/);
  // device point of (300,300): 0.06 * 300 = 18, then x - 10 and 60 - y, then y flipped for SVG
  assert.match(svg, /<path d="M8,-42L80,-42L80,-6" style="fill:none;stroke:rgb\(255,0,0\);stroke-width:0.45/);
  assert.match(svg, /fill-rule:evenodd/); // the ellipse
  assert.match(svg, /stroke-dasharray:3.6;/);
  assert.match(svg, /font-family:serif;font-size:1px;fill:rgb\(0,0,0\)">α<\/text>/); // Symbol a
  assert.match(svg, /font-style:italic[^>]*>x&lt;1<\/text>/);
});

test('EPS: control flow, dictionaries and errors that do not stop the drawing', () => {
  const r = Eps.toSvg(`%!PS\n%%BoundingBox: 0 0 10 10\n/sq { dup mul } def\n0 1 2 { /i exch def i sq 0 moveto 1 1 rlineto stroke } for\nundefinedthing\n<< /a 3 >> /a get 0 moveto 0 1 rlineto stroke\n{ nosuchop } stopped { 5 5 moveto 1 0 rlineto stroke } if\n`);
  assert.equal((r.svg.match(/<path/g) || []).length, 5);
  assert.match(r.svg, /M4,0L5,-1/); // i = 2
  assert.match(r.svg, /M3,0L3,-1/); // from the dictionary
  assert.equal(r.partial, true); // the undefined name
  assert.equal(Eps.toSvg('%!PS\n1 2 add pop\n'), null);
  assert.equal(Eps.toSvg('%!PS\n{ } loop\n'), null); // a runaway loop is cut short
});

test('arXiv import draws EPS and MetaPost figures as SVG unless a browser image exists', async () => {
  const tarball = (files) => {
    const blocks = [];
    for (const [name, text] of Object.entries(files)) {
      const data = Buffer.from(text);
      const h = Buffer.alloc(512);
      h.write(name, 0); h.write('0000644\0', 100); h.write(data.length.toString(8).padStart(11, '0') + '\0', 124); h.write('0', 156); h.write('ustar\0' + '00', 257);
      blocks.push(h, data, Buffer.alloc((512 - (data.length % 512)) % 512));
    }
    blocks.push(Buffer.alloc(1024));
    return zlib.gzipSync(Buffer.concat(blocks));
  };
  const respond = (body) => async () => new Response(body, { status: 200, headers: { 'content-type': 'application/gzip' } });
  const p = await A.importPaper('cond-mat/0503313', { fetch: respond(tarball({
    'art.tex': '\\documentclass{article}\\begin{document}\\includegraphics{hex.eps}\\includegraphics{plot}\\end{document}',
    'hex.eps': FIG, 'plot.eps': FIG, 'plot.png': 'PNG',
    'draws/strands.mps': FIG.replace('%%BoundingBox:', '%%Creator: MetaPost\n%%BoundingBox:'),
    'draws/cached.mps': FIG, 'draws/cached.png': 'PNG',
  })) });
  assert.deepEqual(Object.keys(p.images).sort(), ['draws/cached.png', 'draws/strands.mps', 'hex.eps', 'plot.png']);
  assert.equal(p.images['hex.eps'].type, 'image/svg+xml');
  assert.match(await p.images['hex.eps'].text(), /^<svg /);
  const resolve = A.imageResolver({ 'hex.eps': 'blob:hex', 'plot.png': 'blob:plot' }, p.source);
  assert.equal(resolve('hex.eps'), 'blob:hex');
  assert.equal(resolve('hex'), 'blob:hex');
  assert.equal(resolve('plot'), 'blob:plot');
  assert.equal(p.images['draws/strands.mps'].type, 'image/svg+xml');
  assert.match(await p.images['draws/strands.mps'].text(), /<path /);
  const find = A.imageResolver({ 'draws/strands.mps': 'blob:mps', 'draws/cached.png': 'blob:png' },
    String.raw`\graphicspath{{draws/}}`);
  assert.equal(find('strands'), 'blob:mps');
  assert.equal(find('strands.mps'), 'blob:mps');
  assert.equal(find('cached.mps'), 'blob:png');
});

test('pictures inside EPS files: image data in the file itself, colour images, masks and JPEGs', () => {
  const pngOf = (svg) => {
    const m = /href="data:image\/png;base64,([^"]+)"/.exec(svg);
    return m ? Buffer.from(m[1], 'base64') : null;
  };
  // a 2×2 grey image, read with readhexstring as Level 1 programs do
  const grey = Eps.toSvg(`%!PS-Adobe-3.0 EPSF-3.0
%%BoundingBox: 0 0 20 20
/picstr 2 string def
20 20 scale
2 2 8 [2 0 0 -2 0 2] { currentfile picstr readhexstring pop } image
00ff
ff00
showpage
`);
  assert.ok(grey && !grey.partial, 'drawn in full');
  const png = pngOf(grey.svg);
  assert.ok(png && png.slice(1, 4).toString() === 'PNG', 'a PNG inside');
  assert.match(grey.svg, /<image width="2" height="2" preserveAspectRatio="none" transform="matrix\(10 0 0 10 0 -20\)"/);
  // the drawing after the data still runs
  const after = Eps.toSvg(`%!PS-Adobe-3.0 EPSF-3.0
%%BoundingBox: 0 0 20 20
gsave 1 1 8 [1 0 0 1 0 0] currentfile /ASCII85Decode filter false 3 colorimage
s8W-!~>
grestore
0 0 moveto 20 20 lineto stroke
`);
  assert.ok(after && !after.partial);
  assert.match(after.svg, /<image /);
  assert.match(after.svg, /<path d="M0,0L20,-20"/);
  // a Level 2 image dictionary with a mask in the current colour
  const mask = Eps.toSvg(`%!PS-Adobe-3.0 EPSF-3.0
%%BoundingBox: 0 0 8 1
1 0 0 setrgbcolor 8 1 scale
<< /ImageType 1 /Width 8 /Height 1 /BitsPerComponent 1 /ImageMatrix [8 0 0 -1 0 1] /Decode [0 1]
   /DataSource currentfile /ASCIIHexDecode filter >> imagemask
0f>
`);
  assert.ok(mask && !mask.partial);
  assert.ok(pngOf(mask.svg));
  // a JPEG goes in as it is
  const jpeg = Eps.toSvg(`%!PS-Adobe-3.0 EPSF-3.0
%%BoundingBox: 0 0 4 4
/DeviceRGB setcolorspace
<< /ImageType 1 /Width 4 /Height 4 /BitsPerComponent 8 /ImageMatrix [1 0 0 -1 0 4] /Decode [0 1 0 1 0 1]
   /DataSource currentfile /ASCIIHexDecode filter /DCTDecode filter >> image
FFD8FFE000104A464946FFD9>
`);
  assert.ok(jpeg);
  assert.match(jpeg.svg, /href="data:image\/jpeg;base64,\/9j\/4AAQSkZJRv\/Z"/);
});

test('printer state queries, StandardEncoding, resources and //immediate names', () => {
  const r = Eps.toSvg(`%!PS-Adobe-3.0 EPSF-3.0
%%BoundingBox: 0 0 10 10
currentglobal false setglobal pop currentpacking pop currentscreen pop pop pop
/F /Times-Roman findfont dup length dict copy def
StandardEncoding 65 get /A eq { 0 0 moveto 10 10 lineto stroke } if
/MyProcs 5 dict dup begin /go { 0 10 moveto 10 0 lineto stroke } def end /ProcSet defineresource pop
/MyProcs /ProcSet findresource begin go end
/x { 1 } def /y { //x } def
`);
  assert.ok(r && !r.partial, 'nothing failed');
  assert.equal((r.svg.match(/<path /g) || []).length, 2);
});

test('EPS subset-font control bytes do not make an image invalid SVG', () => {
  const r = Eps.toSvg(String.raw`%!PS
%%BoundingBox: 0 0 50 50
/Helvetica findfont 10 scalefont setfont
0 15 moveto (a\000b\001c\037d) show
0 0 moveto 10 10 lineto stroke
`);
  assert.ok(r.partial);
  assert.match(r.svg, />abcd<\/text>/);
  assert.match(r.svg, /<path/);
  assert.doesNotMatch(r.svg, /[\x00-\x08\x0b\x0c\x0e-\x1f]/);
});

test('bound printer operators survive dictionary changes, preserving colors and glyph offsets', () => {
  const r = Eps.toSvg(String.raw`
%%BoundingBox: 0 0 100 50
10 dict begin
/m /moveto load def
/paint { 0 0 1 setrgbcolor currenthsbcolor sethsbcolor 10 20 m
  /Courier 10 selectfont (ab) [8 2 9 0] xyshow } bind def
currentdict end /paint get exec
`);
  assert.equal(r.partial, false);
  assert.match(r.svg, /matrix\(10 0 0 10 10 -20\)[^>]+fill:rgb\(0,0,255\)[^>]*>a</);
  assert.match(r.svg, /matrix\(10 0 0 10 18 -22\)[^>]*>b</);
});

// ASCII85 of bytes, for inline image data
const a85 = (buf) => {
  let out = '';
  for (let k = 0; k < buf.length; k += 4) {
    const n = Math.min(4, buf.length - k);
    let v = 0;
    for (let q = 0; q < 4; q++) v = v * 256 + (q < n ? buf[k + q] : 0);
    if (n === 4 && v === 0) { out += 'z'; continue; }
    const d = [];
    for (let q = 0; q < 5; q++) { d.unshift(String.fromCharCode(33 + (v % 85))); v = Math.floor(v / 85); }
    out += d.join('').slice(0, n + 1);
  }
  return out + '~>';
};

// Pack known LZW code words with their explicit bit widths. The first few
// output bytes can be read from the SVG's uncompressed embedded PNG.
const lzwWords = (words) => {
  const bits = words.map(([word, width]) => word.toString(2).padStart(width, '0')).join('');
  return Buffer.from(bits.padEnd(Math.ceil(bits.length / 8) * 8, '0').match(/.{8}/g).map((b) => parseInt(b, 2)));
};

const pngRow = (svg) => {
  const png = Buffer.from(/href="data:image\/png;base64,([^"]+)"/.exec(svg)[1], 'base64');
  const compressed = [];
  for (let i = 8; i < png.length;) {
    const n = png.readUInt32BE(i);
    if (png.toString('ascii', i + 4, i + 8) === 'IDAT') compressed.push(png.subarray(i + 8, i + 8 + n));
    i += n + 12;
  }
  return zlib.inflateSync(Buffer.concat(compressed)).subarray(1); // first row, after filter byte
};

test('indexed EPS reads the RGB palette and LZW image from one ASCII85 stream', () => {
  // CLEAR, pixel 0, the next dictionary entry (00), pixel 1, and EOD.
  const stream = lzwWords([256, 0, 258, 1, 257].map((c) => [c, 9]));
  const data = a85(Buffer.concat([Buffer.from([255, 0, 0, 0, 255, 0]), stream]));
  const eps = (bytes) => `%!PS-Adobe-3.0 EPSF-3.0
%%BoundingBox: 0 0 4 1
{/T currentfile/ASCII85Decode filter def[/Indexed/DeviceRGB 1 T 6 string readstring pop]setcolorspace
/F T/LZWDecode filter def
<</ImageType 1/Width 4/Height 1/BitsPerComponent 8/ImageMatrix[1 0 0 -1 0 1]/Decode[0 255]/DataSource F>> image}
exec
${bytes}
`;
  const r = Eps.toSvg(eps(data));
  assert.equal(r.partial, false);
  assert.deepEqual(pngRow(r.svg), Buffer.from([255, 0, 0, 255, 255, 0, 0, 255, 255, 0, 0, 255, 0, 255, 0, 255]));
  const short = a85(Buffer.concat([Buffer.alloc(6), lzwWords([[256, 9], [0, 9], [257, 9]])]));
  assert.equal(Eps.toSvg(eps(short)), null);
});

test('unsupported LZW colour masks do not yield a misleading standalone image', () => {
  const src = `%!PS
%%BoundingBox: 0 0 8 1
{/f currentfile /ASCII85Decode filter /LZWDecode filter def
  8 1 false [1 0 0 -1 0 1] f imagemask
  0 1 0 setrgbcolor
  8 1 false [1 0 0 -1 0 1] f imagemask}
exec
${a85(lzwWords([256, 0, 127, 257].map((c) => [c, 9])))}
`;
  assert.equal(Eps.toSvg(src), null);
});

test('LZW changes width at the declared EarlyChange and resets on CLEAR', () => {
  for (const early of [0, 1]) {
    // 254 literals make the default EarlyChange=1 decoder read 10 bits next;
    // EarlyChange=0 uses 9 bits for one more literal. CLEAR returns to 9 bits.
    const words = [[256, 9], ...Array.from({ length: 255 - early }, () => [96, 9]),
      [255, 10], [256, 10], [127, 9], [257, 9]];
    const width = (255 - early) + 2;
    const r = Eps.toSvg(`%!PS
%%BoundingBox: 0 0 ${width} 1
${width} 1 8 [1 0 0 -1 0 1] currentfile /ASCII85Decode filter << /EarlyChange ${early} >> /LZWDecode filter image
${a85(lzwWords(words))}
`);
    assert.equal(r.partial, false);
    const pixels = pngRow(r.svg);
    assert.equal(pixels.length, width * 4);
    assert.deepEqual([...pixels.subarray(-12)], [96, 96, 96, 255, 255, 255, 255, 255, 127, 127, 127, 255]);
  }
});

test('uncompressed ImageMagick PseudoClass EPS preserves palette colours', () => {
  const src = `%!PS-Adobe-3.0 EPSF-3.0
%%Creator: (ImageMagick)
%%BoundingBox: 0 0 2 1
DisplayImage
0 0
2 1
12.000000
2 1
1
0
0
2
FFFFFF
0010E0
0001

end
%%PageTrailer
%%Trailer
%%EOF
`;
  const r = Eps.toSvg(src);
  assert.equal(r.partial, false);
  assert.deepEqual(pngRow(r.svg), Buffer.from([255, 255, 255, 255, 0, 16, 224, 255]));
  assert.equal(Eps.toSvg(src.replace('0001', '00')), null);
});

test('FlateDecode image data, and an image with a 1-bit mask interleaved by rows (ImageType 3)', () => {
  // 4 × 2 grey picture; each row: 1 mask byte, then 4 grey bytes. Only the left half is shown.
  const rows = Buffer.from([0xc0, 0, 80, 160, 255, 0xc0, 255, 160, 80, 0]);
  for (const level of [0, 9]) {
    const data = a85(zlib.deflateSync(rows, { level }));
    const r = Eps.toSvg(`%!PS-Adobe-3.0 EPSF-3.0
%%BoundingBox: 0 0 40 20
40 20 scale
/f currentfile /ASCII85Decode filter def
/DeviceGray setcolorspace
<< /ImageType 3 /InterleaveType 2
  /DataDict << /ImageType 1 /Width 4 /Height 2 /BitsPerComponent 8 /Decode [0 1]
    /DataSource f /FlateDecode filter /ImageMatrix [4 0 0 -2 0 2] >>
  /MaskDict << /ImageType 1 /Width 4 /Height 2 /BitsPerComponent 1 /Decode [1 0] /ImageMatrix [4 0 0 -2 0 2] >>
>> image
${data}
0 0 moveto 1 1 lineto stroke
`);
    assert.ok(r && !r.partial, 'drawn in full');
    const png = Buffer.from(/href="data:image\/png;base64,([^"]+)"/.exec(r.svg)[1], 'base64');
    // the stored (uncompressed) PNG rows: filter byte, then RGBA
    const raw = zlib.inflateSync(png.subarray(png.indexOf('IDAT') + 4));
    const px = (x, y) => [...raw.subarray(y * 17 + 1 + x * 4, y * 17 + 5 + x * 4)];
    assert.deepEqual(px(1, 0), [80, 80, 80, 255]);
    assert.deepEqual(px(2, 0), [160, 160, 160, 0], 'masked out');
    assert.deepEqual(px(0, 1), [255, 255, 255, 255]);
    assert.match(r.svg, /<path/, 'the program goes on after the data');
  }
});

test('ImageMagick DirectClass pictures are read without running the per-pixel procedure', () => {
  const r = Eps.toSvg(`%!PS-Adobe-3.0 EPSF-3.0
%%Creator: (ImageMagick)
%%BoundingBox: 0 0 3 2
%%BeginProlog
/DirectClassImage { 1 1 1 { pop } for } bind def
/DisplayImage { gsave currentfile 512 string readline pop pop grestore } bind def
%%EndProlog
DisplayImage
0 0
3 2
12.000000
3 2
0
0
FF000000FF000000FF
FFFFFF000000808080
end
%%EOF
`);
  assert.ok(r && !r.partial);
  const png = Buffer.from(/href="data:image\/png;base64,([^"]+)"/.exec(r.svg)[1], 'base64');
  const raw = zlib.inflateSync(png.subarray(png.indexOf('IDAT') + 4));
  assert.deepEqual([...raw.subarray(1, 13)], [255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255]);
  assert.match(r.svg, /width="3" height="2"/);
});

test('XV\'s run-length coded colour-mapped EPS is decoded without running its per-byte procedure', () => {
  // the shape of XV's output: a colour map, then rlecmapimage over runs (count < 128: one
  // index repeated count+1 times) and literal blocks (count >= 128: count-127 indices)
  const xv = (data) => `%!PS-Adobe-2.0 EPSF-2.0
%%Creator: XV Version 3.10a  Rev: 12/29/94  -  by John Bradley
%%BoundingBox: 0 0 40 20
%%EndComments
/origstate save def
20 dict begin
0 0 translate
40 20 scale
/cmap 9 string def
currentfile cmap readhexstring
000000 ffffff ff0000
pop pop
/rlecmapimage {
  /buffer 1 string def
  { currentfile buffer readhexstring pop pop } false 3 colorimage
} bind def
4 2 8\t\t\t% dimensions of data
[4 0 0 -2 0 2]\t\t% mapping matrix
rlecmapimage

${data}

showpage
end
origstate restore
0 0 moveto 1 1 lineto stroke
%%Trailer
`;
  // row 1: a run of 3 white, then black; row 2: the literal red, white, black, red
  const r = Eps.toSvg(xv('0201 0000\n83 02010002'));
  assert.ok(r && !r.partial, 'drawn in full');
  const png = Buffer.from(/href="data:image\/png;base64,([^"]+)"/.exec(r.svg)[1], 'base64');
  const raw = zlib.inflateSync(png.subarray(png.indexOf('IDAT') + 4));
  const px = (x, y) => [...raw.subarray(y * 17 + 1 + x * 4, y * 17 + 4 + x * 4)];
  assert.deepEqual([px(0, 0), px(2, 0), px(3, 0)], [[255, 255, 255], [255, 255, 255], [0, 0, 0]]);
  assert.deepEqual([px(0, 1), px(1, 1), px(2, 1), px(3, 1)], [[255, 0, 0], [255, 255, 255], [0, 0, 0], [255, 0, 0]]);
  assert.match(r.svg, /<path/, 'the program goes on after the data');
  // a colour index the map doesn't have: not decoded here (the program runs as written)
  const bad = Eps.toSvg(xv('0207 0000\n83 02010002'));
  assert.ok(!bad || !bad.svg.includes(/href="([^"]+)"/.exec(r.svg)[1]));
});

test('a raster over the pixel limit (a 300 dpi scan) is drawn on a coarser grid; a much bigger one is left out', () => {
  const scan = (w, h, data) => `%!PS-Adobe-2.0 EPSF-1.2
%%BoundingBox: 0 0 100 100
/picstr ${Math.ceil(w / 8)} string def
100 100 scale
${w} ${h} 1 [${w} 0 0 -${h} 0 ${h}] { currentfile picstr readhexstring pop } image
${data}
0 0 moveto 1 1 lineto stroke
`;
  // 2100 × 2000: each 2 × 2 cell of the grid averages its pixels; the left half black, the right
  // white, and between them pixels 1050 (black) and 1051 (white) share a cell
  const row = '00'.repeat(131) + '1F' + 'FF'.repeat(131) + '\n';
  const r = Eps.toSvg(scan(2100, 2000, row.repeat(2000)));
  assert.ok(r && !r.partial, 'drawn in full');
  assert.match(r.svg, /<image width="2100" height="2000"/, 'in the place of the whole picture');
  const png = Buffer.from(/href="data:image\/png;base64,([^"]+)"/.exec(r.svg)[1], 'base64');
  assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [1050, 1000]);
  const raw = zlib.inflateSync(png.subarray(png.indexOf('IDAT') + 4));
  const px = (x, y) => [...raw.subarray(y * (1050 * 4 + 1) + 1 + x * 4, y * (1050 * 4 + 1) + 4 + x * 4)];
  assert.deepEqual([px(0, 0), px(525, 0), px(526, 0), px(1049, 999)], [[0, 0, 0], [128, 128, 128], [255, 255, 255], [255, 255, 255]]);
  assert.match(r.svg, /<path/, 'the program goes on after the data');
  // over four times the limit: not drawn, and said so
  assert.equal(Eps.toSvg(scan(5000, 4000, '')).partial, true);
});
