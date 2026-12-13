// Offline artwork stand-ins for exercising portrait, square and wide layouts.
// They are deterministic, contain no external resources and never ship.
const palettes = [
  '387ba7 9adbd8 ffd1a1 fce4aa 56899c 123e52',
  '101d49 5259a3 f59bb1 ca83a3 464984 171d46',
  'ab564c f6a468 ffe8ae f2be78 c55949 4a2439',
  '6b9e92 bbe7bb fef5c9 e6f2c1 5e9e88 184d4d',
  '404074 958bca f7cecd f7cdb4 8e78ad 332d60',
  '378bbe a5dffe ffe6ce 8ae1eb 3588a5 194978'
];
export const titles = ['潮汐来信','宵の星','暮色航线','山間の湖','春日薄雾','青空の向こう','花火のあと','风起时','光の庭','月升','夕立のあと','远岸'];
export function landscape(id) {
  const n = (id-1) % 12;
  let seed = 7453 + n;
  const random = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  const repeat = (count, render) => Array.from({length: count}, (_,i)=>render(i)).join('');
  const [sky, haze, light, water, hills, ink] = palettes[(n+(n>5?2:0))%6].split(' ').map(v=>'#'+v);
  const [width,height] = [[1440,990],[930,1400],[1250,1250],[1600,915]][n%4];
  const x = n?370+Math.round(random()*250):362, y = n?180+Math.round(random()*150):240;
  const stars = n%3 === 1 ? repeat(85,()=>`<circle cx="${Math.floor(1000*random())}" cy="${Math.floor(random()*288)}" r="${1+Math.floor(random()*2)}" fill="#fffce8" opacity=".7"/>`) : '';
  const gradient = (id,a,b,c) => `<linearGradient id="${id}" x2="0" y2="1"><stop stop-color="${a}"/><stop offset=".58" stop-color="${b}"/><stop offset="1" stop-color="${c}"/></linearGradient>`;
  const path = (d,fill,opacity=1) => `<path d="${d}" fill="${fill}" opacity="${opacity}"/>`;
  const clouds = repeat(18, () => {
    const a = Math.round(random()*1150-250), b = Math.round(random()*295), l = 40+Math.round(random()*220);
    return path(`M${a} ${b}q${l/4}-10 ${l/3|0}-3q${l/5|0}-23 ${l/3|0}-6l${l/3|0} 5z`,'#fff6da',.29);
  });
  const peaks = repeat(5, i => {
    const phase = random()*10;
    const d = 'M0 429'+repeat(101,j=>{
      const b = (i+1)*20+289 + Math.sin(phase+j*.102)*34+Math.cos(phase+j*.23)*9+random()*9;
      return `L${j*10} ${Math.min(429,b|0)}`;
    })+'V429Z';
    return path(d, i<3?hills:ink, [.3,.44,.72,.42,.72][i]);
  });
  const reflection = repeat(350,()=>{
    const b = random()**2, a = x+(random()-.5)*(110+b*450);
    return path(`M${a|0} ${429+Math.floor(b*225)}h${6+Math.floor(random()*40)}l-6 2h-24Z`,'#fff9cc',.6);
  });
  const waves = repeat(170,()=>{
    const b=random(),a=random()*1100-100;
    return path(`M${a|0} ${429+Math.floor(b*220)}l${Math.floor(random()*100)} 2-47 2Z`,ink,.17);
  });
  const birds = repeat(7,i=>`<path d="M${410+i*24} ${115+Math.floor(random()*60)}q8 -1 11 6q2 -8 10 -10" stroke="${ink}" stroke-width="2" fill="none"/>`);
  const boat = `<g transform="translate(${x+42} 522)"><path fill="${ink}" d="M-34 0h73l-12 9h-53zM-1-79h2V0h-2z"/><path fill="#ffeaba" d="M-3-76V-5h-29Q-14-30-3-76M3-60L32-6H3z"/><path d="M-42 14l49-1 28 3-58 1zM-12 20h30l-1 3h-20z" fill="${ink}" opacity=".5"/></g>`;
  const cape = n%3===0 ? `<path fill="${ink}" d="M529 485l47-28 32-4 33-23 55 4 58-16 52-27 48-2 146-65v209l-124-30-88-7-101-21z"/>
    <g transform="translate(684 436)">
      <path fill="#fff1d2" d="M-17-109h34l10 113h-55z"/>
      <path fill="#df5d49" d="M-18-91h36l3 31h-42zM-23-34h46l2 28h-50z"/>
      <path fill="${ink}" d="M-20-108v-26l20-15 20 15v26h7v5h-54v-5zM-5-55h10v14H-5zM-6-83H6v12H-6z"/>
      <path fill="#fff5b0" d="M-14-130h28v18h-28z"/>
      <path opacity=".21" fill="${ink}" d="M6-103h11l10 107h-20z"/>
    </g>`:'';
  const pines = repeat(24, i=>{
    const a = i*13-30, b=414+i*10+Math.floor(random()*20), h=180-i*6;
    return path(`M${a} ${b}l${h/6|0}-${h}l${h/5|0} ${h}z`, ink);
  });
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 1000 680" preserveAspectRatio="xMidYMid slice">
    <defs>${gradient('sky',sky,haze,light)}${gradient('sea',water,hills,ink)}</defs>
    <rect width="1000" height="440" fill="url(#sky)"/>${stars}${clouds}
    <circle cx="${x}" cy="${y}" r="97" fill="#fffde9" opacity=".14"/><circle cx="${x}" cy="${y}" r="79" fill="#fff8d9"/>
    ${peaks}<rect y="429" height="280" width="1000" fill="url(#sea)"/>${reflection}${waves}${birds}${boat}${cape}
    <path d="M0 371l88 79 14 35 125 82 34 46 154 67H0zM578 680l211-54 124-56 87-71v181z" fill="${ink}"/>${pines}
  </svg>`;
}
