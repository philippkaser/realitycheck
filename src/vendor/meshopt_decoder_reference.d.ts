import type { MeshoptDecoder as D } from 'meshoptimizer/decoder'
export const MeshoptDecoder: Pick<typeof D, 'decodeVertexBuffer' | 'decodeIndexBuffer'>
