export function Icon({ name, size = 18, stroke = 1.8 }) {
  const paths = {
    plants: "M4 10.5 12 4l8 6.5V20a1 1 0 0 1-1 1h-5v-6H10v6H5a1 1 0 0 1-1-1v-9.5Z",
    devices: "M7 3h10a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2Zm1 4h8M8 11h8M8 15h5",
    alerts: "M12 3a6 6 0 0 1 6 6v3.2l1.4 2.3a1 1 0 0 1-.8 1.5H5.4a1 1 0 0 1-.8-1.5L6 12.2V9a6 6 0 0 1 6-6Zm0 18a2.4 2.4 0 0 0 2.3-2h-4.6A2.4 2.4 0 0 0 12 21Z",
    reports: "M4 19V5m0 14h16M8 15l3-4 2.5 2.5L18 8",
    users: "M9 11a3 3 0 1 0 0-6 3 3 0 0 0 0 6Zm7 0a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5ZM4.5 19a4.5 4.5 0 0 1 9 0M14 19c.2-1.6 1.3-3 3.2-3.6A3.8 3.8 0 0 1 21 19",
    pin: "M12 21s6-5.2 6-10a6 6 0 1 0-12 0c0 4.8 6 10 6 10Zm0-8a2 2 0 1 0 0-4 2 2 0 0 0 0 4Z",
    bolt: "M13 2 4 14h7l-1 8 9-12h-7l1-8Z",
    sites: "M4 7h16M4 12h16M4 17h10",
    layers: "M12 3 3 8l9 5 9-5-9-5Zm-9 8 9 5 9-5M3 16l9 5 9-5",
    check: "M5 12.5 9.2 17 19 7",
    cross: "M7 7l10 10M17 7 7 17",
    bell: "M6 16h12l-1.2-2.2V10a4.8 4.8 0 0 0-9.6 0v3.8L6 16Zm4 2.2a2 2 0 0 0 4 0",
    leaf: "M5 19s1-8 8-12c4-2 6 1 6 1s-1 8-7 12c-3 2-7-1-7-1Z",
    calendar: "M6 5h12a2 2 0 0 1 2 2v11a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2Zm-1 5h14M8 3v4M16 3v4",
    power: "M12 3v8M7.5 6.5a7 7 0 1 0 9 0",
    search: "M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14Zm5-2 4 4",
    import: "M12 3v12m0 0 4-4m-4 4-4-4M5 21h14",
    sun: "M12 3v2.2M12 18.8V21M3 12h2.2M18.8 12H21M5.8 5.8l1.5 1.5M16.7 16.7l1.5 1.5M18.2 5.8l-1.5 1.5M7.3 16.7l-1.5 1.5M12 16.5a4.5 4.5 0 1 0 0-9 4.5 4.5 0 0 0 0 9Z",
  };
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={stroke} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={paths[name] || paths.layers} />
    </svg>
  );
}
