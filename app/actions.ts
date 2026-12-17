"use server";

import * as aiActions from "@/lib/actions/ai";
import * as communityActions from "@/lib/actions/community";
import * as sponsorsActions from "@/lib/actions/sponsors";
import * as settingsActions from "@/lib/actions/settings";
import * as submissionsActions from "@/lib/actions/submissions";

/** Server-action entry points. Domain logic lives in `lib/actions/*`. */

export type ActionState = {
  ok: boolean;
  error?: string;
  message?: string;
  payUrl?: string;
  /** private advertiser page where the booking can be changed and analysed */
  manageUrl?: string;
};

export type NewsletterState = ActionState & { confirmUrl?: string };

export async function saveAiAction(formData: FormData) {
  return aiActions.saveAiAction(formData);
}

export async function deleteAiAction(formData: FormData) {
  return aiActions.deleteAiAction(formData);
}

export async function saveModelAction(formData: FormData) {
  return aiActions.saveModelAction(formData);
}

export async function deleteModelAction(formData: FormData) {
  return aiActions.deleteModelAction(formData);
}

export async function savePromptAction(formData: FormData) {
  return aiActions.savePromptAction(formData);
}

export async function submitPromptAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  return aiActions.submitPromptAction(_prev, formData);
}

export async function deletePromptAction(formData: FormData) {
  return aiActions.deletePromptAction(formData);
}

export async function moderatePromptAction(formData: FormData) {
  return aiActions.moderatePromptAction(formData);
}

export async function savePostAction(formData: FormData) {
  return aiActions.savePostAction(formData);
}

export async function deletePostAction(formData: FormData) {
  return aiActions.deletePostAction(formData);
}

export async function setSponsoredAction(formData: FormData) {
  return aiActions.setSponsoredAction(formData);
}

export async function setBoostAction(formData: FormData) {
  return aiActions.setBoostAction(formData);
}

export async function setPostStatusAction(formData: FormData) {
  return aiActions.setPostStatusAction(formData);
}

export async function toggleAppVisibilityAction(formData: FormData) {
  return aiActions.toggleAppVisibilityAction(formData);
}

export async function saveAppAction(formData: FormData) {
  return aiActions.saveAppAction(formData);
}

export async function saveAppPricingAction(formData: FormData) {
  return aiActions.saveAppPricingAction(formData);
}

export async function duplicatePostAction(formData: FormData) {
  return aiActions.duplicatePostAction(formData);
}

export async function toggleAiFlagAction(formData: FormData) {
  return aiActions.toggleAiFlagAction(formData);
}

export async function saveCategoryAction(formData: FormData) {
  return aiActions.saveCategoryAction(formData);
}

export async function deleteCategoryAction(formData: FormData) {
  return aiActions.deleteCategoryAction(formData);
}

export async function saveHomepageAction(formData: FormData) {
  return aiActions.saveHomepageAction(formData);
}

export async function saveMediaAction(formData: FormData) {
  return aiActions.saveMediaAction(formData);
}

export async function deleteMediaAction(formData: FormData) {
  return aiActions.deleteMediaAction(formData);
}

export async function bulkUploadAction(formData: FormData) {
  return aiActions.bulkUploadAction(formData);
}

export async function bulkEditAction(formData: FormData) {
  return aiActions.bulkEditAction(formData);
}

export async function bulkDeleteAction(formData: FormData) {
  return aiActions.bulkDeleteAction(formData);
}

export async function setLogoMediaAction(formData: FormData) {
  return aiActions.setLogoMediaAction(formData);
}

export async function rateModelAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  return communityActions.rateModelAction(_prev, formData);
}

export async function markHelpfulAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  return communityActions.markHelpfulAction(_prev, formData);
}

export async function toggleBookmarkAction(formData: FormData) {
  return communityActions.toggleBookmarkAction(formData);
}

export async function toggleListShareAction(formData: FormData) {
  return communityActions.toggleListShareAction(formData);
}

export async function toggleFollowAction(formData: FormData) {
  return communityActions.toggleFollowAction(formData);
}

export async function postCommunityMessageAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  return communityActions.postCommunityMessageAction(_prev, formData);
}

export async function joinCommunityAction(formData: FormData) {
  return communityActions.joinCommunityAction(formData);
}

export async function saveCommunityRoomAction(formData: FormData) {
  return communityActions.saveCommunityRoomAction(formData);
}

export async function toggleCommunityRoomAction(formData: FormData) {
  return communityActions.toggleCommunityRoomAction(formData);
}

export async function deleteCommunityRoomAction(formData: FormData) {
  return communityActions.deleteCommunityRoomAction(formData);
}

export async function deleteCommunityMessageAction(formData: FormData) {
  return communityActions.deleteCommunityMessageAction(formData);
}

export async function reportCommunityMessageAction(formData: FormData) {
  return communityActions.reportCommunityMessageAction(formData);
}

export async function banCommunityUserAction(formData: FormData) {
  return communityActions.banCommunityUserAction(formData);
}

export async function unbanCommunityUserAction(formData: FormData) {
  return communityActions.unbanCommunityUserAction(formData);
}

export async function reviewCommunityReportAction(formData: FormData) {
  return communityActions.reviewCommunityReportAction(formData);
}

export async function reportRatingAction(formData: FormData) {
  return communityActions.reportRatingAction(formData);
}

export async function reportAiSearchAction(formData: FormData) {
  return communityActions.reportAiSearchAction(formData);
}

export async function markNotificationsReadAction() {
  return communityActions.markNotificationsReadAction();
}

export async function togglePriceAlertAction(formData: FormData) {
  return communityActions.togglePriceAlertAction(formData);
}

export async function subscribeNewsletterAction(_prev: NewsletterState, formData: FormData): Promise<NewsletterState> {
  return communityActions.subscribeNewsletterAction(_prev, formData);
}

export async function confirmNewsletterAction(formData: FormData) {
  return communityActions.confirmNewsletterAction(formData);
}

export async function unsubscribeNewsletterAction(formData: FormData) {
  return communityActions.unsubscribeNewsletterAction(formData);
}

export async function deleteSubscriberAction(formData: FormData) {
  return communityActions.deleteSubscriberAction(formData);
}

export async function reportPromptAction(formData: FormData) {
  return communityActions.reportPromptAction(formData);
}

export async function reviewPromptReportAction(formData: FormData) {
  return communityActions.reviewPromptReportAction(formData);
}

export async function saveDefaultCommunityRoomAction(formData: FormData) {
  return communityActions.saveDefaultCommunityRoomAction(formData);
}

export async function clearCommunityRoomMessagesAction(formData: FormData) {
  return communityActions.clearCommunityRoomMessagesAction(formData);
}

export async function setAllDefaultCommunityRoomsAction(formData: FormData) {
  return communityActions.setAllDefaultCommunityRoomsAction(formData);
}

export async function savePollAction(formData: FormData) {
  return communityActions.savePollAction(formData);
}

export async function deletePollAction(formData: FormData) {
  return communityActions.deletePollAction(formData);
}

export async function votePollAction(formData: FormData) {
  return communityActions.votePollAction(formData);
}

export async function saveChatAdCpmAction(formData: FormData) {
  return sponsorsActions.saveChatAdCpmAction(formData);
}

export async function saveChatAdRatesAction(formData: FormData) {
  return sponsorsActions.saveChatAdRatesAction(formData);
}

export async function saveAdControlsAction(formData: FormData) {
  return sponsorsActions.saveAdControlsAction(formData);
}

export async function setChatAdsBookingOpenAction(formData: FormData) {
  return sponsorsActions.setChatAdsBookingOpenAction(formData);
}

export async function creditAdWalletAction(formData: FormData) {
  return sponsorsActions.creditAdWalletAction(formData);
}

export async function restartChatAdAction(formData: FormData) {
  return sponsorsActions.restartChatAdAction(formData);
}

export async function saveChatAdAction(formData: FormData) {
  return sponsorsActions.saveChatAdAction(formData);
}

export async function toggleChatAdAction(formData: FormData) {
  return sponsorsActions.toggleChatAdAction(formData);
}

export async function toggleAllChatAdsAction(formData: FormData) {
  return sponsorsActions.toggleAllChatAdsAction(formData);
}

export async function deleteChatAdAction(formData: FormData) {
  return sponsorsActions.deleteChatAdAction(formData);
}

export async function topUpChatAdAction(formData: FormData) {
  return sponsorsActions.topUpChatAdAction(formData);
}

export async function saveSponsorshipAction(formData: FormData) {
  return sponsorsActions.saveSponsorshipAction(formData);
}

export async function saveSponsorPricesAction(formData: FormData) {
  return sponsorsActions.saveSponsorPricesAction(formData);
}

export async function addSponsorPlacementAction(formData: FormData) {
  return sponsorsActions.addSponsorPlacementAction(formData);
}

export async function toggleSponsorPlacementAction(formData: FormData) {
  return sponsorsActions.toggleSponsorPlacementAction(formData);
}

export async function deleteSponsorPlacementAction(formData: FormData) {
  return sponsorsActions.deleteSponsorPlacementAction(formData);
}

export async function setSponsorsEnabledAction(formData: FormData) {
  return sponsorsActions.setSponsorsEnabledAction(formData);
}

export async function setSlotBookingOpenAction(formData: FormData) {
  return sponsorsActions.setSlotBookingOpenAction(formData);
}

export async function toggleAllSponsorPlacementsAction(formData: FormData) {
  return sponsorsActions.toggleAllSponsorPlacementsAction(formData);
}

export async function renewSponsorPlacementAction(formData: FormData) {
  return sponsorsActions.renewSponsorPlacementAction(formData);
}

export async function submitSponsorRequestAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  return sponsorsActions.submitSponsorRequestAction(_prev, formData);
}

export async function updateSponsorBookingAction(formData: FormData): Promise<void> {
  return sponsorsActions.updateSponsorBookingAction(formData);
}

export async function requestChatTopUpAction(formData: FormData): Promise<void> {
  return sponsorsActions.requestChatTopUpAction(formData);
}

export async function savePaymentSettingsAction(formData: FormData) {
  return sponsorsActions.savePaymentSettingsAction(formData);
}

export async function testRazorpayKeysAction() {
  return sponsorsActions.testRazorpayKeysAction();
}

export async function testCashfreeKeysAction() {
  return sponsorsActions.testCashfreeKeysAction();
}

export async function testCashfreeWebhookAction() {
  return sponsorsActions.testCashfreeWebhookAction();
}

export async function cancelPaidCampaignAction(formData: FormData) {
  return sponsorsActions.cancelPaidCampaignAction(formData);
}

export async function releaseRefundAction(formData: FormData) {
  return sponsorsActions.releaseRefundAction(formData);
}

export async function markRefundSettledAction(formData: FormData) {
  return sponsorsActions.markRefundSettledAction(formData);
}

export async function markPaymentPaidAction(formData: FormData) {
  return sponsorsActions.markPaymentPaidAction(formData);
}

export async function reviewSponsorRequestAction(formData: FormData) {
  return sponsorsActions.reviewSponsorRequestAction(formData);
}

export async function savePromoBookingAction(formData: FormData) {
  return sponsorsActions.savePromoBookingAction(formData);
}

export async function deletePromoBookingAction(formData: FormData) {
  return sponsorsActions.deletePromoBookingAction(formData);
}

export async function deleteRatingAction(formData: FormData) {
  return settingsActions.deleteRatingAction(formData);
}

export async function toggleRoleAction(formData: FormData) {
  return settingsActions.toggleRoleAction(formData);
}

export async function saveSettingsAction(formData: FormData) {
  return settingsActions.saveSettingsAction(formData);
}

export async function saveSeoAction(formData: FormData) {
  return settingsActions.saveSeoAction(formData);
}

export async function createUserAction(formData: FormData) {
  return settingsActions.createUserAction(formData);
}

export async function toggleBanAction(formData: FormData) {
  return settingsActions.toggleBanAction(formData);
}

export async function deleteUserAction(formData: FormData) {
  return settingsActions.deleteUserAction(formData);
}

export async function saveUserProfileAction(formData: FormData) {
  return settingsActions.saveUserProfileAction(formData);
}

export async function deleteUserRatingsAction(formData: FormData) {
  return settingsActions.deleteUserRatingsAction(formData);
}

export async function updateRatingAction(formData: FormData) {
  return settingsActions.updateRatingAction(formData);
}

export async function setRatingStatusAction(formData: FormData) {
  return settingsActions.setRatingStatusAction(formData);
}

export async function clearRatingReportsAction(formData: FormData) {
  return settingsActions.clearRatingReportsAction(formData);
}

export async function recalculateRankingAction() {
  return settingsActions.recalculateRankingAction();
}

export async function setUserAccessAction(formData: FormData) {
  return settingsActions.setUserAccessAction(formData);
}

export async function saveRoleAction(formData: FormData) {
  return settingsActions.saveRoleAction(formData);
}

export async function deleteRoleAction(formData: FormData) {
  return settingsActions.deleteRoleAction(formData);
}

export async function changePasswordAction(formData: FormData) {
  return settingsActions.changePasswordAction(formData);
}

export async function saveEmailSettingsAction(formData: FormData) {
  return settingsActions.saveEmailSettingsAction(formData);
}

export async function broadcastNotificationAction(formData: FormData) {
  return settingsActions.broadcastNotificationAction(formData);
}

export async function deleteNotificationAction(formData: FormData) {
  return settingsActions.deleteNotificationAction(formData);
}

export async function queueNewsletterAction() {
  return settingsActions.queueNewsletterAction();
}

export async function deliverOutboxAction() {
  return settingsActions.deliverOutboxAction();
}

export async function queueTestEmailAction(formData: FormData) {
  return settingsActions.queueTestEmailAction(formData);
}

export async function deleteEmailAction(formData: FormData) {
  return settingsActions.deleteEmailAction(formData);
}

export async function saveAiSearchAction(formData: FormData) {
  return settingsActions.saveAiSearchAction(formData);
}

export async function testAiSearchAction() {
  return settingsActions.testAiSearchAction();
}

export async function clearSearchCacheAction(formData: FormData) {
  return settingsActions.clearSearchCacheAction(formData);
}

export async function setSearchReportStatusAction(formData: FormData) {
  return settingsActions.setSearchReportStatusAction(formData);
}

export async function savePageAction(formData: FormData) {
  return settingsActions.savePageAction(formData);
}

export async function saveMenuAction(formData: FormData) {
  return settingsActions.saveMenuAction(formData);
}

export async function saveSocialsAction(formData: FormData) {
  return settingsActions.saveSocialsAction(formData);
}

export async function saveGamificationAction(formData: FormData) {
  return settingsActions.saveGamificationAction(formData);
}

export async function resetLeaderboardAction() {
  return settingsActions.resetLeaderboardAction();
}

export async function saveSecurityAction(formData: FormData) {
  return settingsActions.saveSecurityAction(formData);
}

export async function unblockIpAction(formData: FormData) {
  return settingsActions.unblockIpAction(formData);
}

export async function blockIpAction(formData: FormData) {
  return settingsActions.blockIpAction(formData);
}

export async function restoreBackupAction(formData: FormData) {
  return settingsActions.restoreBackupAction(formData);
}

export async function saveChangelogAction(formData: FormData) {
  return settingsActions.saveChangelogAction(formData);
}

export async function deleteChangelogAction(formData: FormData) {
  return settingsActions.deleteChangelogAction(formData);
}

export async function saveAppearanceAction(formData: FormData) {
  return settingsActions.saveAppearanceAction(formData);
}

export async function submitFeedbackAction(formData: FormData) {
  return submissionsActions.submitFeedbackAction(formData);
}

export async function setFeedbackStatusAction(formData: FormData) {
  return submissionsActions.setFeedbackStatusAction(formData);
}

export async function deleteFeedbackAction(formData: FormData) {
  return submissionsActions.deleteFeedbackAction(formData);
}

export async function submitPricingReportAction(formData: FormData) {
  return submissionsActions.submitPricingReportAction(formData);
}

export async function setPricingReportStatusAction(formData: FormData) {
  return submissionsActions.setPricingReportStatusAction(formData);
}

export async function deletePricingReportAction(formData: FormData) {
  return submissionsActions.deletePricingReportAction(formData);
}

export async function submitToolAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  return submissionsActions.submitToolAction(_prev, formData);
}

export async function reviewToolSubmissionAction(formData: FormData) {
  return submissionsActions.reviewToolSubmissionAction(formData);
}

export async function submitContributionAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  return submissionsActions.submitContributionAction(_prev, formData);
}

export async function reviewContributionAction(formData: FormData) {
  return submissionsActions.reviewContributionAction(formData);
}

export async function claimListingAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  return submissionsActions.claimListingAction(_prev, formData);
}

export async function reviewClaimAction(formData: FormData) {
  return submissionsActions.reviewClaimAction(formData);
}

export async function replyToReviewAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  return submissionsActions.replyToReviewAction(_prev, formData);
}
