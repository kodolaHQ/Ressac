# « Cacher pour l'agent », and the marks

Part of [Ressac's security documentation](README.md). Limits: [Known limits › « Cacher pour l'agent » and the marks](limits.md#cacher-pour-lagent-and-the-marks).

## What a click hides, and where it goes

« Cacher pour l'agent » is the toolbar button, or the page's context menu on a selection or a text. You point at a value on the page and confirm it in a bubble: « Cacher « {texte} » pour l'agent ? », with its type, and a name split into « Prénom(s) » and « Nom ».

- « Cacher » asks Touch ID every time.
- It then writes an ordinary passport entry (`how: "click"`, `from: <site>`) into the passport of the tab's profile.
- The entry's « Remplissable sur » host is the top page's site. Always the top page's: a value in an embedded frame is masked on the host page, not when the frame's site is opened directly. And only an https one.
- A value already in the passport only gains the site.
- The value saved is the text frozen at the pick, shown in the bubble. What the page does to the element afterwards never reaches the passport.
- Only your gesture in Ressac's own frames creates or removes an entry or a site. No page, child-actor message or agent tool can.

## The pointer never reaches the page while you pick

- The outline, the animation and the bubble are drawn by Ressac, in frames over the content area.
- From the moment the viewfinder is armed until the toast appears (through the bubble and Touch ID), Ressac's layer takes the pointer. It asks the page's read-only actor what text lies at that point. So the page never sees the pointer resting over the value you picked while the bubble is up.
- A click beside the bubble closes it (never during a save).
- With the toast, the page gets its pointer, clicks and wheel back. « Annuler » stays clickable on the toast.
- The actor listens to no page event, and adds, styles or selects nothing in the page.
- It reads the visible text with a rule close to the agent read's: opacity, with the ancestors', at least 0.05; a fully transparent colour is invisible; a UA widget's inner text is skipped.
- The pick takes the top page's site from the parent. A pick whose top page changed before the bubble opens is dropped.

## Four honest endings

| Ending | What you see | When the value was already in the passport |
|---|---|---|
| `hidden` | The value is masked on this page now (the kernel's runs cover it all). | |
| `next` | « Masqué à partir de la prochaine conversation » (the conversation in progress keeps the sites it had at its first tool call). | |
| `agentReached` | « Ajouté à votre passeport. Ce site, ouvert par l'agent, n'est pas retenu. » | « Ce site, ouvert par l'agent, n'est pas retenu. » |
| `notHere` | « Ajouté à votre passeport, mais pas masqué sur cette page. » (an http page, or a top page Ressac cannot name as a passport site). | « Pas masqué sur cette page. » |

- `hidden` asks what every token masks: each open conversation's and the main token's.
- For an e-mail, the kernel masks the part before the `@`, so `hidden` needs only that part covered.
- **A tab the agent reached never gets its site added.** A tab Ressac does not know counts as reached.
- The ending asks the kernel (`mask.runs`), which only peeks at the conversation's sources and never fixes them.

## The toast

- « Masqué pour l'agent », with « Annuler ».
- The undo removes what the hide added (the entry, or only the site), without Touch ID, and only within 8 s of the gesture.
- « L'agent a peut-être déjà lu cette page. » shows when the page's origin is in the kernel's set of origins whose content the agent or a harvest was shown (`readOn`, `packages/kernel/src/access/policy.ts`). That set is a fact, not a grant:
  - it counts any tab, closed tabs included, and reads with no tab at all: page reads, captures, dev tools, `read_history`, widget and action harvests;
  - it lasts for the Ressac session (in memory only: a restart forgets it, while a resumed conversation still holds the text);
  - it keeps at most 1000 origins, oldest out.

## The marks: « voir ce qu'il ne voit pas »

- While the agent's aura is on a tab, and on that tab only, Ressac hatches each text the agent would receive masked there.
- The kernel decides, for every open conversation and the tab's zone:
  - in your sources: every detector form, the passport and filled values;
  - on the rest of the web: the high-risk forms and the values filled there.
- The hatches are drawn by Ressac in a frame over the page, never in it. The actor only measures: the page's visible text, then the rects of the masked runs, with a detached range. Nothing in the page changes, and no listener is installed in it.
- They follow a scroll, a resize or a change because Ressac re-measures every 250 ms while the aura is on. Never because the page tells it.
- They fade out with the aura, and start over at each new document.

### What the marks read

Limits: [Known limits](limits.md#cacher-pour-lagent-and-the-marks).

- **Frames.** A frame of the page's own origin is marked: its text is part of the agent's read of the page. It is measured in place, through the frame's transform (rotated, scaled). A pick inside a frame, transformed or not, maps the point through the frame's drawn box. A hatch in a rotated frame covers the upright box around the rotated text.
- **Which conversation.** The aura can come from any window's conversation, or from the main token.
- **Hidden text.** The pick and the marks use the agent read's rule for text a person cannot see (`stealthy`, the same lines as `page-actor.ts`, kept equal by a test), without its background-colour check.
  - Faded means opacity with the ancestors' under 0.05.
  - Text the colour of the background found on its ancestors is pickable and hatched, because a sibling may draw an image under it (white text on a header photo).
  - Text inside a shadow root is pickable.
  - The agent's search reads leave that text out where its page read keeps it. The marks follow the page read.
- **How text is joined.** The marks are computed on the page's text joined as the agent's page read joins it: runs of spaces collapsed, a line break at each block and each `<br>`, preformatted text as written. Each masked run is mapped back to the text as written. A form field's value is joined as its own block (the page read leaves fields out; the HTML read masks them).
- **Timing.** The marks re-measure the hatches' place every 250 ms, and a measure only reads the rects of masked runs. They walk the page's text and ask the kernel again only every second (at once after a passport change, a conversation opened or ended, or a hatched text removed from the page).
- **The wheel.** While the viewfinder is armed, the wheel scrolls the scrolling box under the pointer (a list, a panel, a frame), or the page once that box is at its end or cannot scroll (an embedded video or map), as a person's wheel does. In a rotated frame, the wheel moves along the frame's own axes.
