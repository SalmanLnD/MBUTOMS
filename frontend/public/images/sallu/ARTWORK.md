# Sallu artwork

Generated with the built-in imagegen tool using the approved fitter, photo-matched sample selected on 4 December 2026: exec-c91698c6-8ad5-457d-8d8c-842c8bc72317.png. The later average-build sample is not used.

Shared prompt: preserve the approved adult facial likeness, short wavy black fringe, trimmed moustache and fuller chin beard, fit build, teal polo, navy trousers and brown shoes, with polished 3D rendering. Complete figures at consistent scale, transparent background, no text. Background extraction passes remove grid lines, motion marks and haze.

- character-atlas.png: 3x3. Front, left profile, back; three right-facing walking steps; ouch, look left, look right.
- reactions-atlas.png: 5x3. Ouch, surprise, offended, recoil left, recoil right; sad stomach rub, dizzy, startled jump, shielding head, ticklish laugh; tongue-out wink, grumpy pointing, pleading, gasp, playful boxing.
- gaze-atlas.png: 4x4. Steep up-left, shallow up-left, up-front, steep up-right; left profile, upper-left, upper-right, right profile; steep down-left, shallow down-left, down-front, steep down-right; level front-left, level front-right, back-left over shoulder, back-right over shoulder.
- portrait.png: dedicated head-and-shoulders avatar of the approved face.

Gaze and reaction frame bounds in frontend/src/utils/salluSpriteFrames.json are measured from alpha content within each cell. Character poses retain the uniform 3x3 layout used by CSS walking animations. All final PNGs are stored beside this file.

On 4 December 2026 the character and gaze atlases were regenerated with larger heads and facial features to match the emote scale, preserving the approved face, fit build and pose mappings. Gaze alpha bounds were remeasured.
