// Small line icons are drawn on a 24-unit grid. Each host button supplies its accessible label.
const paths={
  search:'M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0ZM15 15l6 6',
  layers:'M12 3 2 8l10 5 10-5-10-5ZM2 12l10 5 10-5M2 16l10 5 10-5',
  globe:'M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0ZM2 12h20M12 2c-6 5-6 15 0 20 6-5 6-15 0-20Z',
  time:'M16.5 9.5a4.5 4.5 0 1 1-9 0 4.5 4.5 0 1 1 9 0ZM2 17h20M6 21h12M12 2V.8M4.5 9.5H2M22 9.5h-2.5M6.6 4.2 5 2.6m12.4 1.6L19 2.6',
  ancient:'M3.2 8A9.5 9.5 0 1 1 3 16M3 3v5h5M12 7v5l3.5 2',
  forces:'m13 2-9 12h7l-1 8 10-13h-8l1-7Z',
  plus:'M12 5v14M5 12h14',minus:'M5 12h14',
  home:'M20 12a8 8 0 1 1-16 0 8 8 0 1 1 16 0ZM12 1v5m0 12v5M1 12h5m12 0h5M14 12a2 2 0 1 1-4 0 2 2 0 1 1 4 0Z',
  full:'M3 9V3h6M15 3h6v6m0 6v6h-6m-6 0H3v-6',
  close:'m6 6 12 12M6 18 18 6',
  info:'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0ZM12 11v5m0-9v.4',
  download:'M12 2v13m-5-5 5 5 5-5M4 15v5h16v-5',
  link:'m10 13 4-4m-6 1-3.5 3.5a4.2 4.2 0 0 0 6 6L14 16m2-2 3.5-3.5a4.2 4.2 0 0 0-6-6L10 8',
  night:'M20 15A9 9 0 0 1 9 4a9 9 0 1 0 11 11ZM18 3v6m-3-3h6',
  relief:'m2 19 9-15 5 9 2-3 4 9H2Zm5-8 3 1 2-2 2 1',
  thermal:'M9 14V5a3 3 0 0 1 6 0v9a5 5 0 1 1-6 0Zm3-5v9m6-12h3m-3 4h2',
  natural:'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0ZM4 9l5 2 1.5 4 2.5.5L12 20m2-16-2 4 4 2 1 2 4-1',
  arrow:'M4 12h15M13 6l6 6-6 6',
  play:'M6 3v18l14-9z',pause:'M8 5v14m8-14v14',
  undo:'M8 5 3 10l5 5M3 10h11c8 0 8 10 2 10h-4',
  pin:'M19 10c0 5-7 12-7 12S5 15 5 10a7 7 0 1 1 14 0ZM14.5 10a2.5 2.5 0 1 1-5 0 2.5 2.5 0 1 1 5 0Z',
  menu:'M4 7h16M4 12h16M4 17h16',
}
export type Icon=keyof typeof paths
export function icon(id:Icon){
  return `<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${paths[id]}"/></svg>`
}
