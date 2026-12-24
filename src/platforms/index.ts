import { registerPlatform } from '@/core/platform/registry';
import { YouTubeAdapter } from './youtube/YouTubeAdapter';

registerPlatform(new YouTubeAdapter());
