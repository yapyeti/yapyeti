/** True when the name, added to a path, is a folder inside it and not another place. */
export function isFolderName(name: string): boolean {
  // eslint-disable-next-line no-control-regex
  return !!name && !/[\\/\u0000-\u001f\u007f]/.test(name) && name !== '.' && name !== '..';
}
