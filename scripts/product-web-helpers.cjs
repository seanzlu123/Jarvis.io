async function openConversationActions(page) {
  await page.getByRole("button", { name: "Conversation actions", exact: true }).click();
}
async function openDiagnostics(page) {
  await openConversationActions(page);
  await page.getByRole("button", { name: "Open Diagnostics", exact: true }).click();
}
module.exports = { openConversationActions, openDiagnostics };
