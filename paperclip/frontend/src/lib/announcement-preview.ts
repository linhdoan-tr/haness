import type {Announcement} from "@paperclipai/shared";

// Local announcement examples are optional checkout content. The design guide
// must still build and show its static artwork when those examples are absent.
const animationExamples = import.meta.glob<string>(
    "../../../announcements/examples/animated/assets/78bafb6adbfd9da899cdbb5d934b4c0b9df5d419d6f0a5104a87a7b25dcc6bd8.html",
    {query: "?raw", import: "default", eager: true},
);
const animatedHero = Object.values(animationExamples)[0];

/** Design guide / Storybook only. Never a runtime feed fallback. */
export const announcementPreview: Announcement = {
    id: "preview-work-together",
    eyebrow: "New in Paperclip",
    title: "Give your next idea a team",
    description: "Bring agents, projects, and work together. Set the direction, then follow your team’s progress in Paperclip.",
    image: {path: `assets/${"0".repeat(64)}.png`, alt: "Paperclip — ideas become work"},
    secondaryLink: {kind: "external", label: "Learn more", url: "https://paperclip.ing"},
    primaryAction: {kind: "route", label: "Explore your projects", path: "/projects"},
};

export const announcementAnimationPreview: Announcement = {
    ...announcementPreview,
    animation: animatedHero ? {
        path: "assets/78bafb6adbfd9da899cdbb5d934b4c0b9df5d419d6f0a5104a87a7b25dcc6bd8.html",
        alt: "Agents plan, build and review work together."
    } : undefined,
};
export const announcementAnimationPreviewSrc = animatedHero
    ? `data:text/html;charset=utf-8,${encodeURIComponent(animatedHero)}`
    : undefined;
