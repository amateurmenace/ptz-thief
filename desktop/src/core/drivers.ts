export type Component = 'atem' | 'video'
export type Check = { mac: boolean; sdk: boolean; atem: boolean; video: boolean; preview: boolean }
export type InstallStatus = {
  component: Component
  phase: 'preparing' | 'downloading' | 'checking' | 'installing'
  percent?: number
}
export type Installer = {
  component: Component
  platform: 'Mac OS X' | 'Windows'
  title: string
  release: string
  archive: string
  bytes: number
  unpack: string
  files: string[]
}

// Explicit release pins match the commissioned switcher API and frame helper.
// A newer device firmware and a newer SDK are separate commissioning decisions.
const atem = '45adf85e999e46399299b8f74882c70d'
const mac = (
  component: Component,
  title: string,
  release: string,
  archive: string,
  bytes: number,
  unpack: string,
): Installer => ({
  component,
  platform: 'Mac OS X',
  title,
  release,
  archive,
  bytes,
  unpack,
  files: [unpack],
})
export const packages: Installer[] = [
  mac(
    'atem',
    'ATEM Switchers 10.4 Update',
    atem,
    'Blackmagic_ATEM_Switchers_Macintosh_10.4.zip',
    5190262542,
    'Blackmagic_ATEM_Switchers_10.4.dmg',
  ),
  mac(
    'video',
    'Desktop Video 16.6',
    'a812801e60db4d26818c9fee88d6f827',
    'Blackmagic_Desktop_Video_Macintosh_16.6.zip',
    1045974772,
    'Blackmagic_Desktop_Video_16.6.dmg',
  ),
  {
    component: 'atem',
    platform: 'Windows',
    title: 'ATEM Switchers 10.4 Update',
    release: atem,
    archive: 'Blackmagic_ATEM_Switchers_Windows_10.4.zip',
    bytes: 4960551930,
    unpack: 'Install ATEM v10.4.exe',
    files: [
      'Install ATEM v10.4.exe',
      'InstallerSupport.dat',
      'BlackmagicSwitchers.cab',
      'BlackmagicSwitchersLegacy.cab',
      'BlackmagicSwitchersPlugins.cab',
      'BlackmagicSwitchersSupport.cab',
      'ATEM Constellation Manual.pdf',
      'ATEM Control Panels Manual.pdf',
      'ATEM Mini Manual.pdf',
      'ATEM SDI Manual.pdf',
      'ATEM Television Studio Manual.pdf',
      'Production Studio Switchers Manual.pdf',
    ],
  },
]
export function missing(check: Check, component: unknown) {
  if (
    !check.sdk ||
    (component !== 'atem' && component !== 'video') ||
    check[component] ||
    (component === 'video' && !check.preview)
  )
    return
  return packages.find(
    (p) => p.component === component && p.platform === (check.mac ? 'Mac OS X' : 'Windows'),
  )
}
export const sizeGB = (p: Installer) => (p.bytes / 1e9).toFixed(2) + ' GB'
export function downloadPage(p: Installer) {
  return (
    'https://www.blackmagicdesign.com/support/download/' + p.release + '/' + encodeURIComponent(p.platform)
  )
}
export function matchesDownload(p: Installer, name: string, total: number, chain: string[]) {
  if (name !== p.archive || total !== p.bytes || chain.length !== 1) return false
  try {
    const u = new URL(chain[0])
    return (
      u.origin === 'https://sw.blackmagicdesign.com' &&
      !u.username &&
      !u.password &&
      u.pathname.endsWith('/' + p.archive)
    )
  } catch {
    return false
  }
}
