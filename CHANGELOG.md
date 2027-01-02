# Changelog

## [Unreleased]

### Changed

- Settings reopens on the section you were last on; a link that names a section still wins.

## [1.1.0] - 2026-12-27

### Added

- Activity: the exact date and time of a refusal on hover, the year for entries from earlier years, a refused-write count in the sidebar, and a Newest button in the pager.
- Sites: the search box filters the Popular sites chips and says how many sites are guarded versus suggested; `/` focuses it.
- Popup: today's refused-write count in the footer, and a keyboard shortcut to open the popup.
- Support reports: bulk selection, a count of what is selected, and one-click copying of a report's number.
- Settings: a skip link past the sidebar, and arrow-key navigation in the Appearance picker.
- Your own key: a show/hide button while typing it.
- `build_site.py --check`, so the generated site docs cannot drift from the coverage files.
- zanadir in CI: it reports which kinds of checks the pipeline runs and whether each can fail.
- The guard-every-site browser suite runs on every pull request.

### Fixed

- Opening a Security panel and pressing Enter focuses the field you meant, including the new PIN on first setup; Escape returns focus to the toggle.
- A switch you just moved stays where you put it, disabled with a spinner, through the popup's three-second refresh instead of snapping back.
- A site's long domain list is shortened to two names and a count, with the full list on hover.
- The Sites add box reports a host that is already guarded instead of silently doing nothing.
- The support report sends on Enter in the email field.
- Socket refusals in the same millisecond get distinct keys, so a report no longer collides.
- The scrub check fails on a file it cannot decode instead of passing it.

### Tests

- Nineteen test pull requests across the popup, the settings page, the harness, the judge and the account page frames: settings counts, the current tab, `scrollToSection`, the release name check, `retryKey`, theme storage, sign-in helpers, `browserNameOf`, Escape on the Sites search, the Activity empty state with reduced motion, the scrub helpers, confetti cleanup, the settings lock, the harness loaders and joins, query-schema drift, the judge thresholds and live score selection, and the offline judge regression suite.

### Dependencies

- Fourteen Dependabot updates, including `@anthropic-ai/sdk` from 1.3.0 to 1.23.0.

## [1.0.1] - 2026-11-10

### Fixed

- LinkedIn: a post's comment box, a company page's message box and LinkedIn's own error toasts open again; they were refused as writes.
- Refusals by the built-in rules (PUT, PATCH, DELETE, form posts, blocked paths) now show the in-page notice too.
- The notice shows above a site's open dialog, and beside a site's own toast instead of covering it.
- A site resending a refused request counts as one change in Activity and the notice.
- An agent's browser signed in by a setup link applies a site removal made on the Pro account while an agent works there.
- Support reports with a binary request body (a refused gzip request on LinkedIn) send again; they failed on the service.
- Pro account page: the report and PIN dialogs cover the whole window instead of being clipped to the framed section.

### Changed

- Guard every site: a site with a profile gets its whole profile whether its switch is on or not.
  In the popup, a site's switch then allows or guards that site, and an allowed host stays fully unguarded.

### Added

- Pro: "Try the demo" on the Pro settings card and the account page; framed settings follow the account page's light or dark theme.

## [1.0.0] - 2026-11-05

First release.

[1.0.1]: https://github.com/onlyreadai/onlyread/releases/tag/v1.0.1
[1.0.0]: https://github.com/onlyreadai/onlyread/releases/tag/v1.0.0
[1.1.0]: https://github.com/onlyreadai/onlyread/releases/tag/v1.1.0
