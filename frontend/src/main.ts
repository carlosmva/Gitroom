import { bootstrapApplication } from '@angular/platform-browser';
import { provideHttpClient } from '@angular/common/http';
import { AppComponent } from './app/app.component';
import { applyAccent, readAccent } from './app/accent';

// Before the first paint, so the saved color never flashes amber.
applyAccent(readAccent());

bootstrapApplication(AppComponent, {
  providers: [provideHttpClient()],
}).catch((error: unknown) => console.error(error));
