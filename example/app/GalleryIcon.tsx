const paths = {
  share: 'M12 15V3m-5 5 5-5 5 5M6 12H4v9h16v-9h-2',
  download: 'M12 3v12m-5-5 5 5 5-5M4 16v4h16v-4',
  close: 'm6 6 12 12M18 6 6 18',
  previous: 'M20 12H4m7-7-7 7 7 7',
  next: 'M4 12h16m-7-7 7 7-7 7',
}

export function GalleryIcon({ name }: { name: keyof typeof paths }) {
  return (
    <svg
      width="20"
      height="20"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.75"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={paths[name]} />
    </svg>
  )
}
