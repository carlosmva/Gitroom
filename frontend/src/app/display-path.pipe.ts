import { Pipe, PipeTransform } from '@angular/core';

@Pipe({ name: 'displayPath', standalone: true })
export class DisplayPathPipe implements PipeTransform {
  transform(path: string): string {
    if (!path.startsWith('\\\\?\\')) return path;
    const tail = path.slice(4);
    if (/^[a-z]:\\/i.test(tail)) return tail;
    if (/^UNC\\/i.test(tail)) return '\\\\' + tail.slice(4);
    return path;
  }
}
