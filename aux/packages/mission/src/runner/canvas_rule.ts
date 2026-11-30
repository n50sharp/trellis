// D40 (v0.11.0): apps that paint their own controls (Google Earth and other Flutter/canvas apps) show no names in a
// snapshot, so a click on them must be found and checked by eye. One wording, used by the mission runner turn text
// and by the Operate assistant's pane rules.

export const CANVAS_APP_RULE =
  "When an app draws its own controls (a canvas app such as Google Earth: the snapshot shows no names for them, only a few links or an Enable accessibility button), " +
  "take a screenshot and find the target on it with vision BEFORE you click, then click that spot. Take a screenshot AFTER the click and check on it that what you meant to change did change. " +
  "Never judge a canvas click only by the URL or the snapshot changing. If the snapshot lists the control by name, click it by ref instead.";
