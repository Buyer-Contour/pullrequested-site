export function prismSourceQuery(search) {
  const params = new URLSearchParams(search);
  const source = new URLSearchParams([...params].filter(([key]) => key === 'ref' || key === 'r'));
  return source.size ? '?' + source : '';
}
