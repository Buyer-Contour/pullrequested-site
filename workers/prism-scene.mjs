const dayMs = 86_400_000;
const sceneDetails = {
  retreat: [
    'A third lantern was lit by the moss gate.',
    'Mira folded a spare mat beside the smallest cushion.',
    'A flat blue stone appeared at the edge of the pool.',
    'Someone set a bowl of rainwater where the path turns.',
    'A loose reed slipped across the stepping stones.',
    'A fern uncurled beside the entrance.',
    'Mira hung a little bell under the eaves.',
    'A stripe of morning light reached the farthest mat.',
  ],
  bar: [
    'Juniper set a blue coaster on the corner stool.',
    'Someone opened the side window a finger’s width.',
    'A sprig of mint appeared in the chipped pitcher.',
    'Juniper left a blank record sleeve by the turntable.',
    'A brass button turned up on the windowsill.',
    'Someone drew a crescent in the chalkboard’s corner.',
    'A little paper boat drifted into the fountain.',
    'Juniper moved the lamp closer to the window.',
  ],
};

const firstDay = Date.UTC(2026, 11, 13) / dayMs;
export const nextPrismSceneDate = (now) => new Date((Math.floor(now / dayMs) + 1) * dayMs).toISOString().slice(0, 10);

export function prismSceneChanges(experience, now) {
  const day = Math.floor(now / dayMs);
  const details = sceneDetails[experience];
  const entry = (utcDay) => {
    const offset = (utcDay - firstDay) % details.length;
    return { date: new Date(utcDay * dayMs).toISOString().slice(0, 10),
      detail: details[(offset + details.length) % details.length] };
  };
  return { scene_change: entry(day), recent_scene_changes: [day - 1, day - 2].filter((utcDay) => utcDay >= firstDay).map(entry) };
}
