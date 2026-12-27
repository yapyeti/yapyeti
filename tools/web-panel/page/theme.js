// Before anything is painted: the theme that was chosen or, without one, the one of the system.
{
  const isLight = matchMedia('(prefers-color-scheme: light)');
  const apply = () => {
    document.documentElement.dataset.theme =
      localStorage.getItem('panel-theme') ?? (isLight.matches ? 'light' : 'dark');
  };
  apply();
  isLight.addEventListener('change', apply);
}
