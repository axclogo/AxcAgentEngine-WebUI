import React from 'react';
import { createRoot } from 'react-dom/client';
import { createHttpClient } from '../src/client';
import '@douyinfe/semi-ui/dist/css/semi.min.css';
import { EmbedExamples } from '../examples/embed';
const client = createHttpClient();
createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <EmbedExamples client={client} />
  </React.StrictMode>,
);
