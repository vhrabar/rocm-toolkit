import { packageGlobs } from '../../src/linux/downloads.js'

describe('packageGlobs', () => {
  it.each([
    ['apt', ['/t/pkgs/*.deb']],
    ['legacy', ['/t/pkgs/*.deb']],
    ['dnf', ['/t/pkgs/*/packages/*.rpm']],
    ['zypper', ['/t/pkgs/*/*/*.rpm']]
  ] as const)('%s keeps only the packages', (flow, globs) => {
    expect(packageGlobs(flow, '/t/pkgs')).toEqual(globs)
  })
})
