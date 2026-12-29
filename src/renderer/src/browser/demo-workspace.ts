import { DEFAULT_REQUEST } from '../stores/generation-store'
import { nextBrowserId, type BrowserState } from './browser-db'
import { demoResult, drawDemoImage } from './demo-image'

const scenes = [
  ['Golden hour', 'sunset, warm orange sky, sun reflection'],
  ['Midnight', 'moonlight, stars, deep blue sky'],
  ['Sea breeze', 'turquoise sea, clear sky, summer'],
  ['First light', 'dawn, pink sky, morning haze']
]
const negativePrompt = 'lowres, blurry, text, watermark'
const promptFor = (light: string): string =>
  `scenery, sailboat, distant mountains, birds, ${light}, atmospheric perspective`

// Runs once, in the transaction that creates the demo store.
export function seedDemo(state: BrowserState): void {
  const id = (): number => nextBrowserId(state)
  state.settings = {
    onboarding_pending: '0',
    ui_layout: 'studio',
    ui_language: 'ko',
    main_params: JSON.stringify({ prompt: promptFor(scenes[0][1]), negativePrompt })
  }
  state.activeAccountId = 'demo'
  state.accounts.push({
    id: 'demo',
    label: 'Demo',
    token: 'demo',
    active: true,
    prefix: 'demo',
    suffix: '',
    length: 4
  })
  state.fragments = [
    {
      id: id(),
      name: 'Light',
      content: scenes.map(([, light]) => light).join('\n'),
      folderId: null
    },
    { id: id(), name: 'Weather', content: 'sea mist\nclear sky\ngentle rain', folderId: null }
  ]
  state.characters = ['sailor, white jacket, navy cap', 'traveler, red scarf, backpack'].map(
    (prompt, i) => ({
      id: id(),
      name: i ? 'Ren' : 'Haru',
      prompt,
      negativePrompt: '',
      enabled: false,
      center: { x: i ? 0.7 : 0.3, y: 0.5 },
      folderId: null,
      thumbnail: ''
    })
  )

  const presetId = id()
  state.scenePresets.push({
    id: presetId,
    name: 'Voyage',
    defaultWidth: null,
    defaultHeight: null,
    characterIds: null
  })
  for (const [index, [name, light]] of scenes.entries()) {
    const prompt = promptFor(light)
    const sceneId = id()
    const width = [832, 1024, 1216, 832][index]
    const height = [1216, 1024, 832, 1216][index]
    state.promptPresets.push({
      id: id(),
      name,
      prompt,
      negativePrompt,
      params: { width, height },
      promptParts: null
    })
    for (let i = 0; i < 3; i++) {
      const offset = index + 4 * i
      const seed = 426180 + offset
      const request = { ...DEFAULT_REQUEST, prompt, negativePrompt, width, height, seed }
      const canvas = drawDemoImage(request)
      const { base64, payloadJson } = demoResult(request, canvas)
      const filePath = `data:image/webp;base64,${base64}`
      const thumbnail = base64
      state.images.push({
        id: id(),
        filePath,
        base64,
        thumbnail,
        payloadJson,
        seed,
        kind: 'generated',
        createdAt: new Date(Date.now() - offset * 180000).toISOString(),
        sceneId: i ? sceneId : null,
        favorite: i === 1
      })
      if (i === 1) {
        state.scenes.push({
          id: sceneId,
          presetId,
          name,
          prompt,
          negativePrompt,
          width,
          height,
          reserveCount: 0,
          reserves: {},
          thumbnail,
          thumbnailPath: filePath,
          imageCount: 2,
          hasFavorite: true
        })
        state.libraryImages.push({
          id: id(),
          name: name + '.webp',
          filePath,
          base64,
          thumbnail,
          width,
          height,
          stackId: null
        })
        state.charRefs.push({
          id: id(),
          name,
          thumbnail,
          enabled: false,
          refType: 'style',
          strength: 0.7,
          fidelity: 1,
          folderId: null
        })
      }
    }
  }
  state.images.sort((a, b) => b.createdAt.localeCompare(a.createdAt))
}
