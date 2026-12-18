import { hue } from '@/lib/hue';

export function Monogram({ name }: { name: string }) {
  return <span aria-hidden className="monogram" data-hue={hue(name)}>{name.trim().split(/\s+/).slice(0, 2).map(s => s[0]).join('').toUpperCase()}</span>;
}

export function Mark() {
  return <svg viewBox="0 0 40 40" width="36" height="36" aria-hidden className="rev-mark">
    <rect width="40" height="40" rx="12" fill="#5750EB"/>
    <path d="M7 20 33 7 20 34 17 23Z" fill="white"/>
    <path d="m17 23 16-16-20 14Z" fill="#AEA7FF"/>
    <path d="M8 29l4-4m0 7 3-3" stroke="#71FAD1" strokeWidth="2.5" strokeLinecap="round"/>
  </svg>;
}

export function Flight() {
  return <svg className="flight" viewBox="0 0 580 210" aria-hidden="true">
    <circle cx="438" cy="116" r="86" fill="var(--sun)" opacity=".28"/>
    <circle cx="438" cy="116" r="68" fill="var(--sun)"/>
    <path fill="#fff" opacity=".7" d="M308 94q4-9 13-7 12-26 32-5 14-5 20 12ZM468 59q6-14 20-10 16-31 41-3 16-4 25 13Z"/>
    <path fill="#aba8fa" d="M80 210 220 140l45 14 89-45 76 40 70-31 80 6v86Z"/>
    <path fill="#8279f7" d="M90 210q109-72 236-48t254-86v134Z"/>
    <path fill="#5447ce" d="M245 210q124-59 229-58 67 2 106-29v87Z"/>
    <path fill="#302786" d="M375 210q100-44 205-45v45Z"/>
    <path d="M28 171C84 89 202 90 192 139c-11 48-123-21 72-66" stroke="var(--flight-line)" strokeWidth="2" strokeDasharray="5 7" strokeLinecap="round" fill="none"/>
    <g className="plane">
      <path d="M247 64 364 19l-64 87-9-31Z" fill="#6555f5"/>
      <path d="m247 64 117-45-85 52Z" fill="white"/>
      <path d="m279 71 85-52-73 56-12 18Z" fill="#352893"/>
      <path d="m279 93 12-18 4 12Z" fill="#a9b5ff"/>
    </g>
    <path fill="var(--flight-line)" d="M207 30l3 10 10 3-10 3-3 10-3-10-10-3 10-3ZM394 74l2 7 7 2-7 2-2 7-2-7-7-2 7-2Z"/>
  </svg>;
}
