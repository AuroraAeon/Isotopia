import {defineConfig} from 'vite'
import react from '@vitejs/plugin-react'
export default defineConfig({base:'./',plugins:[react()],server:{host:'127.0.0.1',port:4173},build:{target:'es2022',assetsInlineLimit:120000,chunkSizeWarningLimit:1100},worker:{format:'es'}})
