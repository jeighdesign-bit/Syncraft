import { ArrowUpRight } from 'lucide-react';
import styles from './PrintShopSpotlight.module.css';

export default function ShopBanner({ shop, preview = false, children }) {
  const { logo, product, detail } = shop.images;
  return (
    <div className={styles.shop}>
      <div className={styles.copy}>
        <small>Featured shop · {shop.location || 'Your location'}</small>
        <h2>{shop.business_name || 'Your print shop'}</h2>
        <p>{shop.description || 'Tell designers what you print.'}</p>
        <div className={styles.actions}>
          {preview ? <span className={styles.primary}>Visit shop ↗</span> :
            <a className={styles.primary} href={shop.website} rel="noopener noreferrer" target="_blank">Visit shop <ArrowUpRight size={16} /></a>}
          {children}
        </div>
      </div>
      <div className={styles.photos}>
        {product ? <img src={product} alt="Printed product" /> : <span>Product photo</span>}
        {logo ? <img src={logo} alt="Shop logo" /> : <span>Logo</span>}
        {detail ? <img src={detail} alt="Print detail" /> : <span>Detail photo</span>}
      </div>
    </div>
  );
}
