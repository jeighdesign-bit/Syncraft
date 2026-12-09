import { Download, ImageMinus, Maximize, Spline, WandSparkles } from 'lucide-react';
import AdobeAppIcon from '@/components/AdobeAppIcon';
import CreditAmount from '@/components/CreditAmount';
import Select from '@/components/Select';
import { CREDIT_COST } from '@/lib/pricing';
import styles from './ObjectLayers.module.css';

const actions = [
  { key: 'vectorize', label: 'Vectorizer', icon: Spline, cost: CREDIT_COST.logoVectorize },
  { key: 'upscale', label: 'Upscale', icon: Maximize, cost: CREDIT_COST.upscale },
  { key: 'background', label: 'Background Remover', icon: ImageMinus, cost: CREDIT_COST.removeBg },
  { key: 'edit', label: 'AI Edit', icon: WandSparkles, cost: CREDIT_COST.artworkEdit },
];
const formats = [
  { key: 'psd', label: 'PSD', title: 'Download a PSD with editable object layers' },
  { key: 'png', label: 'PNG', title: 'Download a PNG with transparency' },
  { key: 'jpg', label: 'JPEG', title: 'Download a JPEG with white behind transparent areas' },
];

export default function ObjectLayersMenus({ busy, ready, onExport, targetName, onTool, onExportVector, layerPending, artworkActions, onArtworkAction }) {
  const exports = onExportVector ? [...formats, { key: 'layer-svg', label: 'Selected layer SVG', title: 'Download the selected vector layer' }] : formats;
  return <div className={styles.menuControls}>
    <Select compact menuPlacement="top" aria-label="Actions" displayLabel={layerPending ? 'Processing layer…' : 'Actions'} menuHeading={targetName}
      onChange={event => {
        const { value } = event.target;
        const action = actions.find(item => item.key === value);
        if (action) onTool?.(action.key, action.label);
        else onArtworkAction?.(value);
      }}
      renderOption={({ value, label }) => {
        const action = actions.find(item => item.key === value);
        if (!action) return <span className={styles.artworkActionLabel}>{label}</span>;
        const { icon: Icon, cost } = action;
        return <span className={styles.menuItem}><Icon size={15} aria-hidden="true" />{label}
          <CreditAmount amount={cost} unit="" className={styles.cost} /></span>;
      }}>
      {actions.map(({ key, label }) => <option key={key} value={key} disabled={!!busy || !onTool}>{label}</option>)}
      {artworkActions?.map(({ key, label }) => <option key={key} value={key} title={label} disabled={!!busy}>{label}</option>)}
    </Select>
    <Select compact menuPlacement="top" aria-label="Exportation" displayLabel="Exportation"
      onChange={event => event.target.value === 'layer-svg' ? onExportVector() : onExport(event.target.value)}
      renderOption={({ value, label }) => <span className={styles.menuItem}>
        {value === 'psd' ? <AdobeAppIcon app="ps" /> : <Download size={15} aria-hidden="true" />}{label}
      </span>}>
      {exports.map(({ key, label, title }) => <option key={key} value={key} title={title}
        disabled={!!busy || !onExport || (key === 'psd' && !ready)}>{label}</option>)}
    </Select>
  </div>;
}
