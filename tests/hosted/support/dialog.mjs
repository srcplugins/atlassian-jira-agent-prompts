/**
 * Jira's and the app's modal dialogs. Atlassian's cookie notice is also a dialog, shown to an
 * account that has not answered it yet, so an unscoped `getByRole('dialog')` can match it too.
 * Tests leave the notice unanswered; they only keep it out of their locators.
 *
 * @param {import('@playwright/test').Page} page
 */
export function modals(page) {
  return page.getByRole('dialog').filter({ hasNotText: 'Atlassian cookies and' });
}
