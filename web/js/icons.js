// The drawings of the icons, on a grid of 24. Constant markup: nothing a person wrote ever goes in here.

export const ICONS = {
  home: '<path d="M4 11.2 12 4.5l8 6.7V19a1 1 0 0 1-1 1h-4.6v-5.6H9.6V20H5a1 1 0 0 1-1-1z"/>',
  library: '<path d="M5 4.5v15M10 4.5v15M14.4 5.4l4.4 14"/>',
  new: '<rect x="4" y="4" width="16" height="16" rx="4.5"/><path d="M12 8.4v7.2M8.4 12h7.2"/>',
  edit: '<path d="M4.5 19.5h3.7L19 8.7 15.3 5 4.5 15.8z"/><path d="m13 7.3 3.7 3.7"/>',
  file: '<path d="M13.5 3.8H7.8A1.8 1.8 0 0 0 6 5.6v12.8a1.8 1.8 0 0 0 1.8 1.8h8.4a1.8 1.8 0 0 0 1.8-1.8V8.3z"/><path d="M13.5 3.8v4.5H18"/>',
  settings:
    '<path d="M4 7.5h7.5M16.5 7.5H20M4 16.5h3.5M12.5 16.5H20"/><circle cx="14" cy="7.5" r="2.4"/><circle cx="10" cy="16.5" r="2.4"/>',
  back: '<path d="M14.5 6 8.5 12l6 6"/>',
  go: '<path d="m9.5 6 6 6-6 6"/>',
  check: '<path d="m5.5 12.5 4.2 4.2 8.8-9.4"/>',
  close: '<path d="m6.5 6.5 11 11m0-11-11 11"/>',
  plus: '<path d="M12 5.5v13M5.5 12h13"/>',
  minus: '<path d="M5.5 12h13"/>',
  play: '<path d="M8 5.2v13.6a.9.9 0 0 0 1.4.75l10-6.8a.9.9 0 0 0 0-1.5l-10-6.8A.9.9 0 0 0 8 5.2z" fill="currentColor" stroke="none"/>',
  pause:
    '<g fill="currentColor" stroke="none"><rect x="6.5" y="5" width="4" height="14" rx="1.3"/><rect x="13.5" y="5" width="4" height="14" rx="1.3"/></g>',
  back10:
    '<g stroke-width="1.8"><path d="M3.4 13a8.6 8.6 0 1 0 2.7-6.3L4.4 8.3"/><path d="M4.2 4.4v4.1h4.1"/></g><g stroke-width="1.6"><path d="m8.8 11.6 1.5-1.1v5.6"/><rect x="12.4" y="10.5" width="3.4" height="5.6" rx="1.7"/></g>',
  forward10:
    '<g stroke-width="1.8"><path d="M20.6 13a8.6 8.6 0 1 1-2.7-6.3l1.7 1.6"/><path d="M19.8 4.4v4.1h-4.1"/></g><g stroke-width="1.6"><path d="m8.2 11.6 1.5-1.1v5.6"/><rect x="11.8" y="10.5" width="3.4" height="5.6" rx="1.7"/></g>',
  stop: '<rect x="6.5" y="6.5" width="11" height="11" rx="2" fill="currentColor" stroke="none"/>',
  restart: '<path d="M5 12a7 7 0 1 0 2.3-5.2"/><path d="M4.8 4.5v3.8h3.8"/>',
  mirror:
    '<path d="M12 4v16" stroke-dasharray="2.2 2.5"/><path d="M8.5 7.5 3.5 12l5 4.5z" fill="currentColor"/><path d="m15.5 7.5 5 4.5-5 4.5z"/>',
  flip:
    '<path d="M4 12h16" stroke-dasharray="2.2 2.5"/><path d="M7.5 8.5 12 3.5l4.5 5z" fill="currentColor"/><path d="m7.5 15.5 4.5 5 4.5-5z"/>',
  more: '<g fill="currentColor" stroke="none"><circle cx="12" cy="5.5" r="1.8"/><circle cx="12" cy="12" r="1.8"/><circle cx="12" cy="18.5" r="1.8"/></g>',
  search: '<circle cx="11" cy="11" r="6"/><path d="m15.5 15.5 4 4"/>',
  copy: '<rect x="8.5" y="8.5" width="11" height="11" rx="2.5"/><path d="M5.5 15.5H5a1 1 0 0 1-1-1V5.5a1 1 0 0 1 1-1h9a1 1 0 0 1 1 1V6"/>',
  share: '<path d="M12 15V4.5M8 8l4-4 4 4M5 13.5V18a1.5 1.5 0 0 0 1.5 1.5h11A1.5 1.5 0 0 0 19 18v-4.5"/>',
  save: '<path d="M12 4.5V15m-4-4 4 4 4-4M5 13.5V18a1.5 1.5 0 0 0 1.5 1.5h11A1.5 1.5 0 0 0 19 18v-4.5"/>',
  trash: '<path d="M5 7.5h14M9.5 7.5V5h5v2.5M7 7.5l.8 12h8.4l.8-12M10.5 11v5M13.5 11v5"/>',
  screen:
    '<rect x="3.5" y="4.5" width="17" height="15" rx="3"/><path d="M10 9h6.5M10 12.2h6.5M10 15.4h3.6"/><path d="m6.2 10.4 2 1.8-2 1.8z" fill="currentColor" stroke-width="1"/>',
  ear: '<path d="M6.8 9.4a5.2 5.2 0 0 1 10.4 0c0 3.5-3.7 4.2-3.7 7.3a3.3 3.3 0 0 1-6 1.9"/><path d="M9.9 9.6a2.1 2.1 0 1 1 4.2 0c0 1.7-2.2 1.9-2.2 3.9"/>',
  mic: '<rect x="9" y="3.5" width="6" height="11" rx="3"/><path d="M5.5 11.5a6.5 6.5 0 0 0 13 0M12 18v2.8"/>',
  float:
    '<rect x="3.5" y="4.5" width="17" height="15" rx="3"/><rect x="7" y="7.2" width="10" height="4.6" rx="1.2" fill="currentColor" stroke="none"/>',
  arrow: '<path d="M5 12h13m-5-5 5 5-5 5"/>',
  info: '<circle cx="12" cy="12" r="8"/><path d="M12 11.3v4.5M12 8.3v.1"/>',
  remote:
    '<rect x="7" y="3" width="10" height="18" rx="5"/><circle cx="12" cy="8.5" r="1.7" fill="currentColor" stroke="none"/><path d="M12 13v.1M12 16.5v.1"/>',
  toggle:
    '<path d="M4.5 6.6v10.8a.8.8 0 0 0 1.2.7l7.6-5.4a.8.8 0 0 0 0-1.4L5.7 5.9a.8.8 0 0 0-1.2.7z" fill="currentColor" stroke="none"/><path d="M16.2 7v10M20 7v10"/>',
  up: '<path d="m6 14.5 6-6 6 6"/>',
  down: '<path d="m6 9.5 6 6 6-6"/>',
  dash: '<circle cx="12" cy="12" r="7" stroke-dasharray="3 3.3"/>',
  alert: '<path d="M12 4.5 20.5 19h-17z"/><path d="M12 10v4M12 16.5v.1"/>',
};
