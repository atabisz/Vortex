import type { Locator, Page } from "@playwright/test";

export class DashboardPage {
  readonly page: Page;
  readonly whatsNew: Locator;
  readonly latestNews: Locator;
  readonly customiseButton: Locator;
  readonly doneButton: Locator;
  readonly getStartedSection: Locator;
  readonly introductionVideo: Locator;
  readonly videoOverlay: Locator;
  readonly videoCloseButton: Locator;

  constructor(page: Page) {
    this.page = page;
    this.whatsNew = page.getByText("What's New").first();
    this.latestNews = page.getByText("Latest News").first();
    this.customiseButton = page.getByText(/customi[sz]e/i).first();
    this.doneButton = page.getByText(/done/i).first();
    this.getStartedSection = page.getByText(/get.*started|introduction/i).first();
    // First card of the "Get Started" dashlet; clicking it opens the video in an
    // instructions overlay. Fork: the old text/.modal selectors matched nothing.
    this.introductionVideo = page.locator(".dashlet-onboarding .onboarding-card").first();
    this.videoOverlay = page.locator(".instructions-overlay").first();
    this.videoCloseButton = page.locator(".instructions-overlay-buttons .btn-embed").last();
  }
}
