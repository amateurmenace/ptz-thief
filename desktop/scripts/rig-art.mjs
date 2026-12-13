// Original schematic, built in the same coordinate space as the live indicators.
// Repeated knurling and fasteners stay crisp at any display scale.
export function rigArt() {
  const repeat = (n, fn) => Array.from({ length: n }, (_, i) => fn(i)).join('')
  const bolt = (x, y, r = 4) =>
    `<circle cx="${x}" cy="${y}" r="${r}" fill="#101215" stroke="#65696e"/><path d="M${x - 1.6} ${y + 1.6}l3.2-3.2" stroke="#676b70"/>`
  const barrel = (
    x,
    w,
    r,
    c = 'steel',
    grooves = false,
  ) => `<path d="M${x} ${-r}h${w}a${r * 0.36} ${r} 0 0 1 0 ${r * 2}H${x}a${r * 0.36} ${r} 0 0 1 0 ${-r * 2}" fill="url(#${c})" stroke="#85898b"/>
 ${grooves ? repeat(Math.floor(w / 3), (i) => `<path d="M${x + i * 3} ${-r} a${r * 0.36} ${r} 0 0 0 0 ${r * 2}" fill="none" stroke="#121416" stroke-width="1.7"/>`) : ''}
 <ellipse cx="${x + w}" rx="${r * 0.36}" ry="${r}" stroke="#8e9397" fill="#111316"/>`
  const gear = (x, y, r) => `<g transform="translate(${x} ${y})">
 <circle r="${r}" fill="url(#disk)" stroke="#73777c"/><circle r="${r - 3}" fill="none" stroke="#121418" stroke-width="3"/>
 <circle r="${r - 7}" fill="#24272b" stroke="#82868a"/><circle r="${r - 10}" fill="url(#disk)" stroke="#14171a"/>
 ${repeat(6, (i) => `<g transform="rotate(${60 * i})">${bolt(0, r - 13, 2)}</g>`)}
 </g>`
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 690 316">
 <defs>
 <linearGradient id="steel" x2="0%" y2="100%"><stop stop-color="#35393d"/><stop offset=".06" stop-color="#75797e"/><stop offset=".15" stop-color="#494d50"/><stop offset=".33" stop-color="#303236"/><stop offset=".6" stop-color="#222529"/><stop offset=".87" stop-color="#101113"/><stop offset="1" stop-color="#36393e"/></linearGradient>
 <linearGradient id="dark" x2="0%" y2="100%"><stop stop-color="#25282a"/><stop offset=".12" stop-color="#44474a"/><stop offset=".32" stop-color="#292c30"/><stop offset=".85" stop-color="#101113"/><stop offset="1" stop-color="#2e3133"/></linearGradient>
 <linearGradient id="edge"><stop stop-color="#151719"/><stop offset=".15" stop-color="#616469"/><stop offset=".26" stop-color="#373a3f"/><stop offset=".83" stop-color="#111315"/><stop offset="1" stop-color="#393c40"/></linearGradient>
 <linearGradient id="disk" x1="20%" y1="0%" x2="70%" y2="100%"><stop stop-color="#555a60"/><stop offset=".6" stop-color="#292d31"/><stop offset="1" stop-color="#101215"/></linearGradient>
 <linearGradient id="glass" x1="0%" y1="0%" x2="40%" y2="100%"><stop stop-color="#909c93"/><stop offset=".23" stop-color="#31403d"/><stop offset=".57" stop-color="#12161a"/><stop offset=".91" stop-color="#293037"/><stop offset="1" stop-color="#5a666d"/></linearGradient>
 <linearGradient id="fade" x2="0%" y2="100%"><stop offset=".88" stop-color="white"/><stop offset="1" stop-color="white" stop-opacity="0"/></linearGradient>
 <mask id="cut"><rect width="690" height="316" fill="url(#fade)"/></mask>
 </defs>
 <g stroke-linejoin="round" stroke-linecap="round" mask="url(#cut)">
 <!-- pan drive and grip -->
 <g stroke="#85898d" transform="translate(305 0)">
 <rect x="-24" y="259" width="48" height="68" rx="6" fill="url(#edge)"/>
 <path fill="url(#disk)" d="M-27 273h30v42h-30z"/>
 <rect x="-21" y="278" width="18" height="26" rx="4" fill="#101418" stroke="#616569"/>
 <circle cx="17" cy="285" r="4" fill="#16191c"/>
 <path d="M-36 232v25q0 14 36 14t36-14v-25" fill="url(#edge)"/>
 <ellipse cy="233" rx="36" ry="12" fill="#272a2e"/>
 <path d="M-36 245q2 12 36 12t36-12M-36 248q2 12 36 12t36-12" fill="none" stroke="#0e1011" stroke-width="2"/>
 ${repeat(20, (i) => `<path d="M${i * 3 - 28} ${253 + Math.sin((i / 19) * Math.PI) * 6}v${i % 5 ? 3 : 5}" stroke="#a5a9ac"/>`)}
 </g>
 <!-- rear stabilizer frame -->
 <g stroke="#797f85">
 <path d="M294 239 199 215q-12-4-11-26l6-83 33 3-5 75 108 39 2 15z" fill="url(#disk)"/>
 <path d="m201 115-4 76q0 12 8 14l103 32" fill="none" stroke="#989b9e"/>
 <path d="M236 200 222 150l31-6 24 51" fill="url(#edge)"/>
 <path d="M222 79q-23-9-36 4l-8 47L199 220l31-3-14-75z" fill="url(#edge)"/>
 <path d="M189 123l10 67 12 2-11-70" fill="#17191b"/>
 <rect x="178" y="201" width="71" height="36" rx="16" fill="url(#steel)" transform="rotate(12 214 219)"/>
 ${gear(196, 214, 22)}
 </g>
 <!-- camera cage and body -->
 <g transform="translate(0 6) rotate(-5 342 145)" stroke="#82888e">
 <rect x="258" y="60" width="93" height="19" rx="5" fill="url(#steel)"/>
 <path d="m251 69-19 10v89l34 16 87-6 21-20V82l-25-15z" fill="url(#disk)"/>
 <path d="m252 70 18 11 102 1-26-14Z" fill="#555a5e"/>
 <path d="m269 81 1 101 86-4 17-19V82Z" fill="url(#dark)"/>
 <path d="m228 89 25 4 7 14v53l-9 9-23-6Z" fill="#181a1d"/>
 <path d="m232 97 17 3v60l-17-5Z" fill="#252b2e" stroke="#50575a"/>
 <path d="M280 84v92M347 87v87" stroke="#121416" stroke-width="5"/>
 <rect x="287" y="92" width="50" height="68" rx="4" fill="#23262a" stroke="#464a4f"/>
 ${repeat(7, (i) => `<path d="M293 ${98 + i * 4}h22" stroke="#080a0d" stroke-width="2"/>`)}
 ${repeat(5, (i) => bolt(263 + i * 17, 74, 2.3))}
 ${bolt(294, 151)}${bolt(330, 151)}
 <path d="M315 53h46v12h-46z" fill="url(#steel)"/>
 <rect x="309" y="47" width="56" height="10" rx="3" fill="url(#steel)"/>
 <path d="M312 50h41" stroke="#aaaeb2"/>
 <path d="M354 51q44-2 44 22v116" stroke="#101216" stroke-width="5" fill="none"/>
 <path d="M354 50q45-2 45 22v116" stroke="#84898c" fill="none"/>
 <!-- zoom barrel -->
 <g transform="translate(353 132)">
 ${barrel(-1, 15, 38)}${barrel(14, 17, 43, 'dark')}${barrel(29, 10, 45)}
 ${barrel(38, 33, 46, 'steel', true)}${barrel(71, 16, 44, 'dark')}
 ${barrel(87, 31, 47, 'steel', true)}${barrel(118, 13, 48, 'dark')}
 <path d="M122-48a17 48 0 0 0 0 96" stroke="#c4ed66" stroke-width="2" fill="none"/>
 ${barrel(131, 8, 49)}
 <ellipse cx="139" rx="14.5" ry="43" fill="#181b1d" stroke="#62696f"/>
 <ellipse cx="139" rx="12.5" ry="38" fill="url(#glass)" stroke="#07080a" stroke-width="2"/>
 <ellipse cx="140" rx="9" ry="28" fill="#0e1216" stroke="#454e50"/>
 <ellipse cx="141" rx="6" ry="21" fill="url(#glass)" stroke="#454e50"/>
 <path d="M134-17q4-22 10-10" stroke="#9fafa8" fill="none"/>
 </g>
 <!-- rails and external motor -->
 <rect x="238" y="182" width="137" height="10" rx="3" fill="url(#steel)"/>
 <rect x="251" y="193" width="174" height="6" rx="2" fill="url(#steel)"/>
 <rect x="378" y="173" width="33" height="34" rx="4" fill="url(#edge)"/>
 ${gear(392, 187, 17)}${bolt(392, 187)}
 <path d="M390 171l4-10 8-4h13l5 7v25h-10" fill="url(#disk)"/>
 ${gear(411, 172, 12)}
 <rect x="259" y="198" width="83" height="10" rx="4" fill="url(#dark)"/>
 </g>
 <!-- side gimbal joint and roll arm -->
 <g stroke="#969b9f">
 <path d="M202 114 236 96q17-6 38 2l-15 70-35-2-27-18z" fill="url(#steel)"/>
 <path d="M264 132l34 70 31 9 3 24-45-8q-8-1-14-10l-45-69Z" fill="url(#disk)"/>
 <path d="M262 147l29 61 35 9 M274 171l-12 10 21 33 35 7" stroke="#101214" stroke-width="3" fill="none"/>
 ${repeat(7, (i) => `<path d="M${266 + 2 * i} ${174 + i * 4}l${i % 3 ? 4 : 7}-3" stroke="#a0a4a7"/>`)}
 ${gear(248, 132, 39)}
 <path d="m237 129 8-4 13 2-6 4-14 3 9 4 10-2" stroke="#afb4b7" stroke-width="2.6" fill="none"/>
 <path d="m218 161q-12 21-8 44t37 24l40 1" fill="none" stroke="#101113" stroke-width="6"/>
 <path d="m216 161q-12 21-8 44t37 24l40 1" fill="none" stroke="#53575a" stroke-width="1.5"/>
 ${bolt(290, 218)}${bolt(320, 225)}
 <rect x="311" y="213" width="15" height="3" rx="1" fill="#c4ed66" stroke="none"/>
 </g></g></svg>`
}
